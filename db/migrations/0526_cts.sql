-- Up Migration
-- CTS (correspondence): internal memos, light outgoing and incoming external letters.
-- Phase 7 of the brief, started early at Mohamed's request (12 Dec 2026).
--
--   cts_party           approved external parties (ministries, companies...); letters pick from
--                       here, never free text (brief section 2)
--   cts_correspondence  extension of task for class cts_correspondence: direction, classification,
--                       sender department, dates, external reference, tags
--   cts_recipient       who a letter goes to: a department, a person or an external party, as To
--                       or CC, with the delivery task made for an internal recipient
--   cts_delivery        extension of task for class cts_delivery: the child task that puts a letter
--                       in a recipient's To-Do (assigned to the person, or to the department head);
--                       closing it records "read" (CC) or "done" (To, designated person)
--   cts_referral        routing between offices: from, to, when, note (brief section 2)
--   cts_link            a letter linked to any other task (memo, Case request...), both ways
--
-- Visibility follows the task: the letter is seen by its author, its approvers (approval engine)
-- and whoever holds one of its delivery tasks, through the CTS function app.cts_can_read below,
-- used only by CTS tables. Nothing here changes a platform table.
-- Reading a confidential or restricted letter is read-audited by the module (app.audit_read).

SET LOCAL lock_timeout = '5s';

INSERT INTO app.app_registry (code, name, name_ar, description, default_states) VALUES
  ('cts', 'Correspondence', 'المراسلات', 'Internal memos and external letters (incoming and outgoing).',
   '[{"code": "draft", "label": "Draft", "sharedState": "draft"},
     {"code": "awaiting_approval", "label": "Awaiting approval", "sharedState": "open"},
     {"code": "returned", "label": "Returned to author", "sharedState": "open"},
     {"code": "sent", "label": "Sent", "sharedState": "in_progress"},
     {"code": "closed", "label": "Closed", "sharedState": "closed"},
     {"code": "cancelled", "label": "Cancelled", "sharedState": "cancelled"}]');

-- ---------------------------------------------------------------------------
-- External parties
-- ---------------------------------------------------------------------------
CREATE TABLE app.cts_party (
  id          uuid        NOT NULL DEFAULT app.uuid_v7(),
  tenant_id   uuid        NOT NULL,
  name        text        NOT NULL,
  name_ar     text,
  kind        text        NOT NULL DEFAULT 'other',
  address     text        NOT NULL DEFAULT '',
  contact     text        NOT NULL DEFAULT '',
  email       text,
  active      boolean     NOT NULL DEFAULT true,
  version     integer     NOT NULL DEFAULT 1,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cts_party_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT cts_party_name_uk UNIQUE (tenant_id, name),
  CONSTRAINT cts_party_name_ck CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  CONSTRAINT cts_party_name_ar_ck CHECK (name_ar IS NULL OR length(btrim(name_ar)) BETWEEN 1 AND 200),
  CONSTRAINT cts_party_kind_ck CHECK (kind IN ('ministry', 'government', 'company', 'bank', 'court', 'other')),
  CONSTRAINT cts_party_email_ck CHECK (email IS NULL OR email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  CONSTRAINT cts_party_tenant_fk FOREIGN KEY (tenant_id) REFERENCES app.tenant (id) ON DELETE RESTRICT
);

-- ---------------------------------------------------------------------------
-- The letter (extension of task)
-- ---------------------------------------------------------------------------
CREATE TABLE app.cts_correspondence (
  tenant_id           uuid        NOT NULL,
  id                  uuid        NOT NULL,
  sys_class_name      text        NOT NULL DEFAULT 'cts_correspondence',
  direction           text        NOT NULL,
  -- The Studio service (template) it was written from; NULL for a registered incoming letter.
  service_version_id  uuid,
  -- Copied from the service version by the database (cts_correspondence_versions), never chosen.
  form_version_id     uuid,
  -- The template's form fields (subject...); greeting and body live in the Word file.
  form_data           jsonb       NOT NULL DEFAULT '{}'::jsonb,
  -- CTS's own state (app_registry 'cts'), mapped to task.state by the module.
  cts_state           text        NOT NULL DEFAULT 'draft',
  -- Mandatory classification (brief section 2).
  classification      text        NOT NULL DEFAULT 'normal',
  -- The sending department: filled from the author's department, not chosen. NULL for incoming.
  from_unit_id        uuid,
  -- Incoming: who sent it, their reference and date.
  from_party_id       uuid,
  external_ref        text,
  external_date       date,
  document_date       date        NOT NULL DEFAULT current_date,
  -- Not printed: shown in tracking and the inbox only.
  due_at              timestamptz,
  tags                text[]      NOT NULL DEFAULT '{}',
  -- The official reference, given when the letter is sent: department code / year / counter (IT/2026/0001).
  reference_no        text,
  version             integer     NOT NULL DEFAULT 1,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cts_correspondence_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT cts_correspondence_class_ck CHECK (sys_class_name = 'cts_correspondence'),
  CONSTRAINT cts_correspondence_direction_ck CHECK (direction IN ('internal', 'incoming', 'outgoing')),
  CONSTRAINT cts_correspondence_state_ck CHECK (cts_state IN ('draft', 'awaiting_approval', 'returned', 'sent', 'closed', 'cancelled')),
  CONSTRAINT cts_correspondence_classification_ck CHECK (classification IN ('normal', 'confidential', 'restricted')),
  -- Internal and outgoing letters come from a department and a template; incoming ones from a party.
  CONSTRAINT cts_correspondence_source_ck CHECK (
    CASE direction
      WHEN 'incoming' THEN from_party_id IS NOT NULL AND from_unit_id IS NULL
      ELSE from_party_id IS NULL AND external_ref IS NULL AND external_date IS NULL
    END),
  CONSTRAINT cts_correspondence_form_data_ck CHECK (jsonb_typeof(form_data) = 'object'),
  CONSTRAINT cts_correspondence_template_ck CHECK (direction = 'incoming' OR service_version_id IS NOT NULL),
  CONSTRAINT cts_correspondence_reference_uk UNIQUE (tenant_id, reference_no),
  CONSTRAINT cts_correspondence_external_ref_ck CHECK (external_ref IS NULL OR length(btrim(external_ref)) BETWEEN 1 AND 100),
  CONSTRAINT cts_correspondence_tags_ck CHECK (cardinality(tags) <= 20
    AND array_position(tags, NULL) IS NULL),
  CONSTRAINT cts_correspondence_task_fk FOREIGN KEY (tenant_id, id, sys_class_name)
    REFERENCES app.task (tenant_id, id, sys_class_name) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT cts_correspondence_service_version_fk FOREIGN KEY (tenant_id, service_version_id)
    REFERENCES app.service_version (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cts_correspondence_form_version_fk FOREIGN KEY (tenant_id, form_version_id)
    REFERENCES app.form_version (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cts_correspondence_from_unit_fk FOREIGN KEY (tenant_id, from_unit_id)
    REFERENCES app.org_unit (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cts_correspondence_from_party_fk FOREIGN KEY (tenant_id, from_party_id)
    REFERENCES app.cts_party (tenant_id, id) ON DELETE RESTRICT
);
-- The form version always comes from the service version, as for Case requests.
CREATE OR REPLACE FUNCTION app.tg_cts_correspondence_versions() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app AS $$
BEGIN
  IF NEW.service_version_id IS NULL THEN
    NEW.form_version_id := NULL;
  ELSE
    SELECT sv.form_version_id INTO STRICT NEW.form_version_id
      FROM app.service_version sv WHERE sv.tenant_id = NEW.tenant_id AND sv.id = NEW.service_version_id;
  END IF;
  RETURN NEW;
END
$$;
GRANT EXECUTE ON FUNCTION app.tg_cts_correspondence_versions() TO app_rw, app_worker;
CREATE TRIGGER cts_correspondence_versions BEFORE INSERT OR UPDATE OF service_version_id, form_version_id
  ON app.cts_correspondence FOR EACH ROW EXECUTE FUNCTION app.tg_cts_correspondence_versions();
-- Tags: lower case, no spaces at the ends, 1 to 40 characters each.
CREATE OR REPLACE FUNCTION app.cts_tags_valid(p_tags text[]) RETURNS boolean
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT coalesce(bool_and(t = lower(btrim(t)) AND length(t) BETWEEN 1 AND 40), true) FROM unnest(p_tags) t;
$$;
GRANT EXECUTE ON FUNCTION app.cts_tags_valid(text[]) TO app_rw, app_worker, app_ro;
ALTER TABLE app.cts_correspondence ADD CONSTRAINT cts_correspondence_tags_format_ck CHECK (app.cts_tags_valid(tags));
CREATE INDEX cts_correspondence_tags_idx ON app.cts_correspondence USING gin (tags);
CREATE INDEX cts_correspondence_direction_idx ON app.cts_correspondence (tenant_id, direction, cts_state);
CREATE INDEX cts_correspondence_party_idx ON app.cts_correspondence (tenant_id, from_party_id) WHERE from_party_id IS NOT NULL;
SELECT app.register_extension_table('app.cts_correspondence'::regclass);
INSERT INTO app.class_registry (sys_class_name, app_code, label, number_prefix, extension_table)
VALUES ('cts_correspondence', 'cts', 'Correspondence', 'CTS', 'app.cts_correspondence'::regclass);

-- ---------------------------------------------------------------------------
-- Official reference numbers: {department code}/{year}/{counter}, a counter per department
-- code and calendar year (Dubai time), starting again at 1 each year. The code is the sending
-- department's, or its nearest parent's (Studio > Departments).
-- ---------------------------------------------------------------------------
CREATE TABLE app.cts_reference_sequence (
  tenant_id   uuid     NOT NULL,
  unit_code   text     NOT NULL,
  year        smallint NOT NULL,
  next_value  integer  NOT NULL DEFAULT 1,
  CONSTRAINT cts_reference_sequence_pkey PRIMARY KEY (tenant_id, unit_code, year),
  CONSTRAINT cts_reference_sequence_value_ck CHECK (next_value > 0),
  CONSTRAINT cts_reference_sequence_tenant_fk FOREIGN KEY (tenant_id) REFERENCES app.tenant (id) ON DELETE RESTRICT
);

-- Gives the letter its reference once (a second call returns the same one). Raises
-- cts_no_unit_code when neither the sending department nor a parent has a code.
CREATE OR REPLACE FUNCTION app.cts_assign_reference(p_tenant uuid, p_correspondence uuid, p_at timestamptz DEFAULT now())
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  v_ref  text;
  v_unit uuid;
  v_code text;
  v_year smallint := extract(year FROM p_at AT TIME ZONE 'Asia/Dubai')::smallint;
  v      integer;
BEGIN
  IF p_tenant IS DISTINCT FROM app.ctx_tenant() OR NOT app.cts_can_read(p_tenant, p_correspondence) THEN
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

-- ---------------------------------------------------------------------------
-- Delivery: the recipient's child task (extension of task)
-- ---------------------------------------------------------------------------
CREATE TABLE app.cts_delivery (
  tenant_id          uuid        NOT NULL,
  id                 uuid        NOT NULL,
  sys_class_name     text        NOT NULL DEFAULT 'cts_delivery',
  -- The letter (also task.parent_id; kept here for the FK).
  correspondence_id  uuid        NOT NULL,
  -- action: To or designated person (closes as "done"); info: CC (closes as "read").
  purpose            text        NOT NULL,
  read_at            timestamptz,
  read_by            uuid,
  done_at            timestamptz,
  done_by            uuid,
  version            integer     NOT NULL DEFAULT 1,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cts_delivery_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT cts_delivery_class_ck CHECK (sys_class_name = 'cts_delivery'),
  CONSTRAINT cts_delivery_purpose_ck CHECK (purpose IN ('action', 'info')),
  CONSTRAINT cts_delivery_read_ck CHECK ((read_at IS NULL) = (read_by IS NULL)),
  CONSTRAINT cts_delivery_done_ck CHECK ((done_at IS NULL) = (done_by IS NULL) AND (done_at IS NULL OR read_at IS NOT NULL)),
  CONSTRAINT cts_delivery_task_fk FOREIGN KEY (tenant_id, id, sys_class_name)
    REFERENCES app.task (tenant_id, id, sys_class_name) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT cts_delivery_correspondence_fk FOREIGN KEY (tenant_id, correspondence_id)
    REFERENCES app.cts_correspondence (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT cts_delivery_read_by_fk FOREIGN KEY (tenant_id, read_by) REFERENCES app.app_user (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cts_delivery_done_by_fk FOREIGN KEY (tenant_id, done_by) REFERENCES app.app_user (tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX cts_delivery_correspondence_idx ON app.cts_delivery (tenant_id, correspondence_id);
SELECT app.register_extension_table('app.cts_delivery'::regclass);
INSERT INTO app.class_registry (sys_class_name, app_code, label, number_prefix, extension_table)
VALUES ('cts_delivery', 'cts', 'Correspondence delivery', 'CTD', 'app.cts_delivery'::regclass);

-- ---------------------------------------------------------------------------
-- Recipients
-- ---------------------------------------------------------------------------
CREATE TABLE app.cts_recipient (
  id                 uuid        NOT NULL DEFAULT app.uuid_v7(),
  tenant_id          uuid        NOT NULL,
  correspondence_id  uuid        NOT NULL,
  -- to: addressed (printed); cc: copy (not printed); designated: the action owner (not printed).
  kind               text        NOT NULL,
  unit_id            uuid,
  user_id            uuid,
  party_id           uuid,
  position           smallint    NOT NULL DEFAULT 0,
  -- Made when the letter is sent, for internal recipients.
  delivery_id        uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cts_recipient_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT cts_recipient_kind_ck CHECK (kind IN ('to', 'cc', 'designated')),
  CONSTRAINT cts_recipient_one_target_ck CHECK (num_nonnulls(unit_id, user_id, party_id) = 1),
  CONSTRAINT cts_recipient_designated_ck CHECK (kind <> 'designated' OR user_id IS NOT NULL),
  CONSTRAINT cts_recipient_party_ck CHECK (party_id IS NULL OR kind = 'to'),
  CONSTRAINT cts_recipient_correspondence_fk FOREIGN KEY (tenant_id, correspondence_id)
    REFERENCES app.cts_correspondence (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT cts_recipient_unit_fk FOREIGN KEY (tenant_id, unit_id) REFERENCES app.org_unit (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cts_recipient_user_fk FOREIGN KEY (tenant_id, user_id) REFERENCES app.app_user (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cts_recipient_party_fk FOREIGN KEY (tenant_id, party_id) REFERENCES app.cts_party (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cts_recipient_delivery_fk FOREIGN KEY (tenant_id, delivery_id) REFERENCES app.cts_delivery (tenant_id, id) ON DELETE SET NULL (delivery_id)
);
-- The same target appears once per kind on a letter.
CREATE UNIQUE INDEX cts_recipient_target_uk ON app.cts_recipient
  (tenant_id, correspondence_id, kind, coalesce(unit_id, user_id, party_id));
CREATE INDEX cts_recipient_user_idx ON app.cts_recipient (tenant_id, user_id) WHERE user_id IS NOT NULL;
CREATE INDEX cts_recipient_unit_idx ON app.cts_recipient (tenant_id, unit_id) WHERE unit_id IS NOT NULL;
CREATE INDEX cts_recipient_delivery_idx ON app.cts_recipient (tenant_id, delivery_id) WHERE delivery_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Referrals between offices
-- ---------------------------------------------------------------------------
CREATE TABLE app.cts_referral (
  id                 uuid        NOT NULL DEFAULT app.uuid_v7(),
  tenant_id          uuid        NOT NULL,
  correspondence_id  uuid        NOT NULL,
  from_unit_id       uuid,
  to_unit_id         uuid,
  to_user_id         uuid,
  referred_by        uuid        NOT NULL,
  referred_at        timestamptz NOT NULL DEFAULT now(),
  note               text        NOT NULL DEFAULT '',
  -- The delivery task the referral made.
  delivery_id        uuid,
  CONSTRAINT cts_referral_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT cts_referral_target_ck CHECK (num_nonnulls(to_unit_id, to_user_id) = 1),
  CONSTRAINT cts_referral_note_ck CHECK (length(note) <= 2000),
  CONSTRAINT cts_referral_correspondence_fk FOREIGN KEY (tenant_id, correspondence_id)
    REFERENCES app.cts_correspondence (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT cts_referral_from_unit_fk FOREIGN KEY (tenant_id, from_unit_id) REFERENCES app.org_unit (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cts_referral_to_unit_fk FOREIGN KEY (tenant_id, to_unit_id) REFERENCES app.org_unit (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cts_referral_to_user_fk FOREIGN KEY (tenant_id, to_user_id) REFERENCES app.app_user (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cts_referral_by_fk FOREIGN KEY (tenant_id, referred_by) REFERENCES app.app_user (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cts_referral_delivery_fk FOREIGN KEY (tenant_id, delivery_id) REFERENCES app.cts_delivery (tenant_id, id) ON DELETE SET NULL (delivery_id)
);
CREATE INDEX cts_referral_correspondence_idx ON app.cts_referral (tenant_id, correspondence_id, referred_at);

-- ---------------------------------------------------------------------------
-- Links to other tasks
-- ---------------------------------------------------------------------------
CREATE TABLE app.cts_link (
  tenant_id          uuid        NOT NULL,
  correspondence_id  uuid        NOT NULL,
  -- Any task: another letter, a Case request, later an ITSM ticket.
  linked_task_id     uuid        NOT NULL,
  created_by         uuid        NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cts_link_pkey PRIMARY KEY (tenant_id, correspondence_id, linked_task_id),
  CONSTRAINT cts_link_self_ck CHECK (linked_task_id <> correspondence_id),
  CONSTRAINT cts_link_correspondence_fk FOREIGN KEY (tenant_id, correspondence_id)
    REFERENCES app.cts_correspondence (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT cts_link_task_fk FOREIGN KEY (tenant_id, linked_task_id) REFERENCES app.task (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT cts_link_created_by_fk FOREIGN KEY (tenant_id, created_by) REFERENCES app.app_user (tenant_id, id) ON DELETE RESTRICT
);
-- "Linked from": shown on the other side too.
CREATE INDEX cts_link_linked_idx ON app.cts_link (tenant_id, linked_task_id);

-- ---------------------------------------------------------------------------
-- Timestamps, versions, audit
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['cts_party'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE INSERT OR UPDATE ON app.%I FOR EACH ROW EXECUTE FUNCTION app.tg_timestamps()', t || '_timestamps', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON app.%I FOR EACH ROW EXECUTE FUNCTION app.tg_version()', t || '_version', t);
  END LOOP;
  -- Extension tables are audited by register_extension_table; the others here.
  FOREACH t IN ARRAY ARRAY['cts_party', 'cts_recipient', 'cts_referral'] LOOP
    EXECUTE format($a$CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON app.%I FOR EACH ROW EXECUTE FUNCTION app.tg_audit('tenant_id', 'id')$a$, t || '_audit', t);
  END LOOP;
END
$$;
CREATE TRIGGER cts_link_audit AFTER INSERT OR UPDATE OR DELETE ON app.cts_link
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit('tenant_id', 'correspondence_id');
CREATE TRIGGER cts_correspondence_frozen BEFORE UPDATE ON app.cts_correspondence
  FOR EACH ROW EXECUTE FUNCTION app.tg_immutable_columns('direction', 'service_version_id', 'form_version_id');
-- The reference is given once and never changes.
CREATE OR REPLACE FUNCTION app.tg_cts_reference_frozen() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app AS $$
BEGIN
  IF OLD.reference_no IS NOT NULL AND NEW.reference_no IS DISTINCT FROM OLD.reference_no THEN
    RAISE EXCEPTION 'reference_no is frozen once given' USING ERRCODE = '23514', CONSTRAINT = 'cts_reference_frozen';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER cts_correspondence_reference_frozen BEFORE UPDATE OF reference_no ON app.cts_correspondence
  FOR EACH ROW EXECUTE FUNCTION app.tg_cts_reference_frozen();

-- ---------------------------------------------------------------------------
-- Visibility
-- ---------------------------------------------------------------------------
-- Can the current user read this letter? Its task is visible to them (author, approvers,
-- task.read_all), or they hold one of its delivery tasks. SECURITY DEFINER so that the
-- delivery check sees deliveries the caller cannot list; it returns only true or false.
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
                       OR (t.assigned_to IS NULL AND t.assignment_group_id = ANY (app.ctx_groups()::uuid[])))));
$$;
REVOKE ALL ON FUNCTION app.cts_can_read(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.cts_can_read(uuid, uuid) TO app_rw, app_ro, app_worker;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['cts_party', 'cts_recipient', 'cts_referral', 'cts_link'] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY %I ON app.%I AS RESTRICTIVE FOR ALL TO app_rw, app_worker, app_ro
                     USING (tenant_id = (SELECT app.ctx_tenant())) WITH CHECK (tenant_id = (SELECT app.ctx_tenant()))$p$,
                   t || '_tenant_isolation', t);
    EXECUTE format('CREATE POLICY %I ON app.%I FOR ALL TO app_worker USING (true) WITH CHECK (true)', t || '_worker', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON app.%I TO app_worker', t);
  END LOOP;
END
$$;

-- Recipients read the letter's own row (direction, classification, dates) through CTS: the platform
-- task policies are not touched; the letter's task fields reach them through the CTS module (phase B).
CREATE POLICY cts_correspondence_recipient_read ON app.cts_correspondence FOR SELECT TO app_rw, app_ro
  USING (app.cts_can_read(tenant_id, id));

-- Reference counters: written only through app.cts_assign_reference.
ALTER TABLE app.cts_reference_sequence ENABLE ROW LEVEL SECURITY;
CREATE POLICY cts_reference_sequence_tenant_isolation ON app.cts_reference_sequence AS RESTRICTIVE FOR ALL TO app_rw, app_worker, app_ro
  USING (tenant_id = (SELECT app.ctx_tenant())) WITH CHECK (tenant_id = (SELECT app.ctx_tenant()));
CREATE POLICY cts_reference_sequence_worker ON app.cts_reference_sequence FOR ALL TO app_worker USING (true) WITH CHECK (true);
GRANT SELECT ON app.cts_reference_sequence TO app_worker;

-- Parties: everyone signed in reads them (to pick one); the CTS admin role maintains them.
CREATE POLICY cts_party_read ON app.cts_party FOR SELECT TO app_rw, app_ro USING (true);
CREATE POLICY cts_party_write ON app.cts_party FOR ALL TO app_rw
  USING ((SELECT app.ctx_has_role('cts.admin'))) WITH CHECK ((SELECT app.ctx_has_role('cts.admin')));
GRANT SELECT, INSERT, UPDATE ON app.cts_party TO app_rw;
GRANT SELECT ON app.cts_party TO app_ro;

-- Recipients, referrals and links: read by whoever can read the letter; written by the module
-- in the author's or a recipient's transaction, under the same check.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['cts_recipient', 'cts_referral', 'cts_link'] LOOP
    EXECUTE format($p$CREATE POLICY %I ON app.%I FOR ALL TO app_rw, app_ro
                     USING (app.cts_can_read(tenant_id, correspondence_id))
                     WITH CHECK (app.cts_can_read(tenant_id, correspondence_id))$p$, t || '_follows_letter', t);
    EXECUTE format('GRANT SELECT ON app.%I TO app_ro', t);
  END LOOP;
END
$$;
GRANT SELECT, INSERT, UPDATE, DELETE ON app.cts_recipient TO app_rw;
GRANT SELECT, INSERT ON app.cts_referral TO app_rw;
GRANT SELECT, INSERT, DELETE ON app.cts_link TO app_rw;

-- Down Migration
DROP FUNCTION IF EXISTS app.cts_assign_reference(uuid, uuid, timestamptz);
DROP TABLE IF EXISTS app.cts_reference_sequence;
DROP TABLE IF EXISTS app.cts_link;
DROP TABLE IF EXISTS app.cts_referral;
DROP TABLE IF EXISTS app.cts_recipient;
DELETE FROM app.class_registry WHERE sys_class_name IN ('cts_delivery', 'cts_correspondence');
DROP TABLE IF EXISTS app.cts_delivery;
DROP TABLE IF EXISTS app.cts_correspondence;
DROP FUNCTION IF EXISTS app.cts_can_read(uuid, uuid);
DROP FUNCTION IF EXISTS app.cts_tags_valid(text[]);
DROP FUNCTION IF EXISTS app.tg_cts_correspondence_versions();
DROP FUNCTION IF EXISTS app.tg_cts_reference_frozen();
DROP TABLE IF EXISTS app.cts_party;
DELETE FROM app.app_registry WHERE code = 'cts';
