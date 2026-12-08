-- Up Migration
-- Base Task model: lookups, class registry, numbering, task, task_text,
-- class-consistent extension pattern, hierarchy rules, RLS, audit and events.

SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- Lookups. Shared task states are the small set every engine understands; each
-- system maps its own states onto these (class_config in Phase 1).
-- ---------------------------------------------------------------------------
CREATE TABLE app.task_state (
  code         text     NOT NULL,
  label        text     NOT NULL,
  is_terminal  boolean  NOT NULL,
  sort_order   smallint NOT NULL,
  CONSTRAINT task_state_pkey PRIMARY KEY (code),
  CONSTRAINT task_state_code_ck CHECK (code ~ '^[a-z_]{2,30}$')
);
INSERT INTO app.task_state (code, label, is_terminal, sort_order) VALUES
  ('draft',       'Draft',       false, 10),
  ('open',        'Open',        false, 20),
  ('in_progress', 'In progress', false, 30),
  ('on_hold',     'On hold',     false, 40),
  ('resolved',    'Resolved',    false, 50),
  ('closed',      'Closed',      true,  60),
  ('cancelled',   'Cancelled',   true,  70);

CREATE TABLE app.task_priority (
  code   smallint NOT NULL,
  label  text     NOT NULL,
  CONSTRAINT task_priority_pkey PRIMARY KEY (code),
  CONSTRAINT task_priority_code_ck CHECK (code BETWEEN 1 AND 5)
);
INSERT INTO app.task_priority (code, label) VALUES
  (1, 'Critical'), (2, 'High'), (3, 'Moderate'), (4, 'Low'), (5, 'Planning');

-- ---------------------------------------------------------------------------
-- Class registry (platform-wide). One row per task type. Changed only by
-- migrations, never at runtime. Per-tenant engine bindings come in Phase 1.
-- ---------------------------------------------------------------------------
CREATE TABLE app.class_registry (
  sys_class_name   text        NOT NULL,
  app_code         text        NOT NULL,
  label            text        NOT NULL,
  number_prefix    text        NOT NULL,
  extension_table  regclass    NOT NULL,
  active           boolean     NOT NULL DEFAULT true,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT class_registry_pkey PRIMARY KEY (sys_class_name),
  CONSTRAINT class_registry_prefix_uk UNIQUE (number_prefix),
  CONSTRAINT class_registry_extension_uk UNIQUE (extension_table),
  CONSTRAINT class_registry_name_ck CHECK (sys_class_name ~ '^[a-z][a-z0-9_]{1,62}$'),
  CONSTRAINT class_registry_app_ck CHECK (app_code ~ '^[a-z][a-z0-9_]{1,30}$'),
  CONSTRAINT class_registry_prefix_ck CHECK (number_prefix ~ '^[A-Z]{2,5}$')
);
CREATE TRIGGER class_registry_timestamps BEFORE INSERT OR UPDATE ON app.class_registry
  FOR EACH ROW EXECUTE FUNCTION app.tg_timestamps();
CREATE TRIGGER class_registry_keys_immutable BEFORE UPDATE ON app.class_registry
  FOR EACH ROW EXECUTE FUNCTION app.tg_immutable_columns('sys_class_name', 'number_prefix', 'extension_table');

GRANT SELECT ON app.task_state, app.task_priority, app.class_registry TO app_rw, app_worker, app_ro;

-- ---------------------------------------------------------------------------
-- Numbering. One counter row per (tenant, prefix), incremented in place with a
-- row lock, so numbers are unique and gap-free (a rollback also rolls back the
-- increment). Never MAX()+1. Trade-off: one hot row per tenant and prefix,
-- which serialises number assignment; fine far beyond 100 numbers per second.
-- ---------------------------------------------------------------------------
CREATE TABLE app.number_sequence (
  tenant_id   uuid    NOT NULL,
  prefix      text    NOT NULL,
  next_value  bigint  NOT NULL DEFAULT 1,
  CONSTRAINT number_sequence_pkey PRIMARY KEY (tenant_id, prefix),
  CONSTRAINT number_sequence_value_ck CHECK (next_value > 0),
  CONSTRAINT number_sequence_tenant_fk FOREIGN KEY (tenant_id) REFERENCES app.tenant (id) ON DELETE RESTRICT,
  CONSTRAINT number_sequence_prefix_fk FOREIGN KEY (prefix) REFERENCES app.class_registry (number_prefix) ON DELETE RESTRICT
);

CREATE OR REPLACE FUNCTION app.next_number(p_tenant_id uuid, p_prefix text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  v bigint;
BEGIN
  UPDATE app.number_sequence SET next_value = next_value + 1
   WHERE tenant_id = p_tenant_id AND prefix = p_prefix
  RETURNING next_value - 1 INTO v;
  IF NOT FOUND THEN
    -- First number for this tenant and prefix. ON CONFLICT covers the race
    -- where two transactions create the counter at the same time.
    INSERT INTO app.number_sequence AS s (tenant_id, prefix, next_value)
    VALUES (p_tenant_id, p_prefix, 2)
    ON CONFLICT (tenant_id, prefix) DO UPDATE SET next_value = s.next_value + 1
    RETURNING s.next_value - 1 INTO v;
  END IF;
  RETURN p_prefix || CASE WHEN v < 10000000 THEN lpad(v::text, 7, '0') ELSE v::text END;
END
$$;

-- ---------------------------------------------------------------------------
-- task: kept narrow. Long text lives in task_text, timers in Phase 1 tables.
-- ---------------------------------------------------------------------------
CREATE TABLE app.task (
  id                   uuid        NOT NULL DEFAULT app.uuid_v7(),
  tenant_id            uuid        NOT NULL,
  company_id           uuid        NOT NULL,
  -- NULL only while state = 'draft': numbers are assigned on submit.
  number               text,
  sys_class_name       text        NOT NULL,
  opened_by            uuid        NOT NULL,
  -- NULL while unassigned.
  assigned_to          uuid,
  -- NULL while no group owns the task.
  assignment_group_id  uuid,
  state                text        NOT NULL DEFAULT 'draft',
  priority             smallint    NOT NULL DEFAULT 4,
  short_description    text        NOT NULL,
  -- NULL for root tasks.
  parent_id            uuid,
  -- NULL when no configuration item is linked. FK added with cmdb_ci in Phase 6.
  cmdb_ci_id           uuid,
  version              integer     NOT NULL DEFAULT 1,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  -- NULL until the task reaches a terminal state.
  closed_at            timestamptz,
  -- NULL unless soft-deleted; set together with deleted_by.
  deleted_at           timestamptz,
  deleted_by           uuid,
  legal_hold           boolean     NOT NULL DEFAULT false,
  CONSTRAINT task_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT task_class_uk UNIQUE (tenant_id, id, sys_class_name),
  CONSTRAINT task_number_uk UNIQUE (tenant_id, number),
  CONSTRAINT task_number_required_ck CHECK (state = 'draft' OR number IS NOT NULL),
  CONSTRAINT task_short_description_ck CHECK (length(btrim(short_description)) BETWEEN 1 AND 160),
  CONSTRAINT task_deleted_pair_ck CHECK ((deleted_at IS NULL) = (deleted_by IS NULL)),
  CONSTRAINT task_closed_ck CHECK (closed_at IS NULL OR closed_at >= created_at),
  CONSTRAINT task_tenant_fk FOREIGN KEY (tenant_id) REFERENCES app.tenant (id) ON DELETE RESTRICT,
  CONSTRAINT task_company_fk FOREIGN KEY (tenant_id, company_id) REFERENCES app.company (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT task_class_fk FOREIGN KEY (sys_class_name) REFERENCES app.class_registry (sys_class_name) ON DELETE RESTRICT,
  CONSTRAINT task_opened_by_fk FOREIGN KEY (tenant_id, opened_by) REFERENCES app.app_user (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT task_assigned_to_fk FOREIGN KEY (tenant_id, assigned_to) REFERENCES app.app_user (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT task_group_fk FOREIGN KEY (tenant_id, assignment_group_id) REFERENCES app.app_group (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT task_deleted_by_fk FOREIGN KEY (tenant_id, deleted_by) REFERENCES app.app_user (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT task_state_fk FOREIGN KEY (state) REFERENCES app.task_state (code) ON DELETE RESTRICT,
  CONSTRAINT task_priority_fk FOREIGN KEY (priority) REFERENCES app.task_priority (code) ON DELETE RESTRICT,
  -- Children block deletion of the parent: purge removes leaves first.
  CONSTRAINT task_parent_fk FOREIGN KEY (tenant_id, parent_id) REFERENCES app.task (tenant_id, id) ON DELETE RESTRICT
);

-- Index plan (each matches a real query; see docs/db/index-plan.md):
--   task_pkey               lookup by id inside the tenant
--   task_number_uk          lookup by number, search by exact number
--   task_class_uk           target of the extension composite FKs
CREATE INDEX task_my_requests_idx ON app.task (tenant_id, opened_by, created_at DESC, id DESC)
  WHERE deleted_at IS NULL;
CREATE INDEX task_assigned_idx ON app.task (tenant_id, assigned_to, state, updated_at DESC)
  WHERE deleted_at IS NULL AND assigned_to IS NOT NULL;
CREATE INDEX task_group_queue_idx ON app.task (tenant_id, assignment_group_id, state, updated_at DESC)
  WHERE deleted_at IS NULL AND assignment_group_id IS NOT NULL;
CREATE INDEX task_children_idx ON app.task (tenant_id, parent_id)
  WHERE parent_id IS NOT NULL;
-- Retention/purge scan (closed tasks past retention, no legal hold).
CREATE INDEX task_closed_idx ON app.task (tenant_id, closed_at)
  WHERE closed_at IS NOT NULL AND legal_hold = false;

-- ---------------------------------------------------------------------------
-- Triggers on task
-- ---------------------------------------------------------------------------
CREATE TRIGGER task_timestamps BEFORE INSERT OR UPDATE ON app.task
  FOR EACH ROW EXECUTE FUNCTION app.tg_timestamps();
CREATE TRIGGER task_version BEFORE UPDATE ON app.task
  FOR EACH ROW EXECUTE FUNCTION app.tg_version();
CREATE TRIGGER task_keys_immutable BEFORE UPDATE ON app.task
  FOR EACH ROW EXECUTE FUNCTION app.tg_immutable_columns('id', 'tenant_id', 'sys_class_name', 'opened_by', 'created_at');

-- Number assignment and closed_at bookkeeping.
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
CREATE TRIGGER task_lifecycle BEFORE INSERT OR UPDATE ON app.task
  FOR EACH ROW EXECUTE FUNCTION app.tg_task_lifecycle();
GRANT EXECUTE ON FUNCTION app.next_number(uuid, text) TO app_rw, app_worker;

-- Hierarchy: no self-parent, no cycles, depth at most 10 (root = depth 1).
-- Hierarchy changes take a per-tenant advisory lock so two concurrent moves
-- cannot build a cycle that neither transaction can see. Trade-off: parent
-- changes in one tenant are serialised; they are rare compared with reads.
-- SECURITY DEFINER: the check must see the whole tree regardless of RLS.
CREATE OR REPLACE FUNCTION app.tg_task_hierarchy() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  max_depth  constant integer := 10;
  anc_depth  integer;
  sub_height integer := 1;
  is_cycle   boolean;
BEGIN
  IF NEW.parent_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.parent_id IS NOT DISTINCT FROM OLD.parent_id THEN
    RETURN NEW;
  END IF;
  IF NEW.parent_id = NEW.id THEN
    RAISE EXCEPTION 'task % cannot be its own parent', NEW.id
      USING ERRCODE = '23514', CONSTRAINT = 'task_hierarchy_self_parent';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('app.task.hierarchy:' || NEW.tenant_id::text, 0));

  WITH RECURSIVE anc AS (
    SELECT t.id, t.parent_id, 1 AS depth, ARRAY[t.id] AS path
      FROM app.task t
     WHERE t.tenant_id = NEW.tenant_id AND t.id = NEW.parent_id
    UNION ALL
    SELECT p.id, p.parent_id, a.depth + 1, a.path || p.id
      FROM anc a
      JOIN app.task p ON p.tenant_id = NEW.tenant_id AND p.id = a.parent_id
     WHERE NOT p.id = ANY (a.path) AND a.depth <= max_depth
  )
  SELECT max(depth), coalesce(bool_or(id = NEW.id), false) INTO anc_depth, is_cycle FROM anc;

  IF is_cycle THEN
    RAISE EXCEPTION 'setting parent % on task % would create a cycle', NEW.parent_id, NEW.id
      USING ERRCODE = '23514', CONSTRAINT = 'task_hierarchy_cycle';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    WITH RECURSIVE sub AS (
      SELECT t.id, 1 AS height, ARRAY[t.id] AS path
        FROM app.task t WHERE t.tenant_id = NEW.tenant_id AND t.id = NEW.id
      UNION ALL
      SELECT c.id, s.height + 1, s.path || c.id
        FROM sub s
        JOIN app.task c ON c.tenant_id = NEW.tenant_id AND c.parent_id = s.id
       WHERE NOT c.id = ANY (s.path) AND s.height <= max_depth
    )
    SELECT max(height) INTO sub_height FROM sub;
  END IF;

  IF coalesce(anc_depth, 0) + sub_height > max_depth THEN
    RAISE EXCEPTION 'task hierarchy deeper than % levels', max_depth
      USING ERRCODE = '23514', CONSTRAINT = 'task_hierarchy_depth';
  END IF;
  RETURN NEW;
END
$$;
GRANT EXECUTE ON FUNCTION app.tg_task_hierarchy() TO app_rw, app_worker;
CREATE TRIGGER task_hierarchy BEFORE INSERT OR UPDATE OF parent_id ON app.task
  FOR EACH ROW EXECUTE FUNCTION app.tg_task_hierarchy();

-- Every task has exactly one matching extension row at commit. The composite
-- FK (tenant_id, id, sys_class_name) on the extension table guarantees the class
-- matches and its primary key guarantees "at most one"; this deferred trigger
-- guarantees "at least one".
CREATE OR REPLACE FUNCTION app.tg_task_require_extension() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  ext   regclass;
  found boolean;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.task WHERE tenant_id = NEW.tenant_id AND id = NEW.id) THEN
    RETURN NULL; -- inserted and deleted in the same transaction
  END IF;
  SELECT extension_table INTO STRICT ext FROM app.class_registry WHERE sys_class_name = NEW.sys_class_name;
  EXECUTE format('SELECT EXISTS (SELECT 1 FROM %s WHERE tenant_id = $1 AND id = $2)', ext)
     INTO found USING NEW.tenant_id, NEW.id;
  IF NOT found THEN
    RAISE EXCEPTION 'task % (%) has no row in %', NEW.id, NEW.sys_class_name, ext
      USING ERRCODE = '23514', CONSTRAINT = 'task_extension_required';
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER task_extension_required AFTER INSERT ON app.task
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.tg_task_require_extension();

-- Extension side: an extension row cannot be deleted while its task exists
-- (it leaves only through ON DELETE CASCADE from task).
CREATE OR REPLACE FUNCTION app.tg_extension_row_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.task WHERE tenant_id = OLD.tenant_id AND id = OLD.id) THEN
    RAISE EXCEPTION 'extension row for task % cannot be deleted while the task exists', OLD.id
      USING ERRCODE = '23514', CONSTRAINT = 'task_extension_required';
  END IF;
  RETURN NULL;
END
$$;

-- Domain events, written in the same transaction as the change.
CREATE OR REPLACE FUNCTION app.tg_task_events() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app AS $$
DECLARE
  base jsonb;
BEGIN
  base := jsonb_build_object(
    'task_id', NEW.id, 'tenant_id', NEW.tenant_id, 'company_id', NEW.company_id,
    'number', NEW.number, 'sys_class_name', NEW.sys_class_name, 'state', NEW.state,
    'priority', NEW.priority, 'opened_by', NEW.opened_by, 'assigned_to', NEW.assigned_to,
    'assignment_group_id', NEW.assignment_group_id, 'parent_id', NEW.parent_id, 'version', NEW.version);

  IF TG_OP = 'INSERT' THEN
    PERFORM app.emit_event('task.created.v1', 'task', NEW.id, NEW.tenant_id, base);
    RETURN NULL;
  END IF;

  IF NEW.state IS DISTINCT FROM OLD.state THEN
    PERFORM app.emit_event('task.state_changed.v1', 'task', NEW.id, NEW.tenant_id,
      base || jsonb_build_object('from_state', OLD.state, 'to_state', NEW.state));
  END IF;
  IF NEW.assigned_to IS DISTINCT FROM OLD.assigned_to
     OR NEW.assignment_group_id IS DISTINCT FROM OLD.assignment_group_id THEN
    PERFORM app.emit_event('task.assigned.v1', 'task', NEW.id, NEW.tenant_id,
      base || jsonb_build_object('previous_assigned_to', OLD.assigned_to,
                                 'previous_assignment_group_id', OLD.assignment_group_id));
  END IF;
  IF NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL THEN
    PERFORM app.emit_event('task.deleted.v1', 'task', NEW.id, NEW.tenant_id, base);
  END IF;
  RETURN NULL;
END
$$;
GRANT EXECUTE ON FUNCTION app.tg_task_events() TO app_rw, app_worker;
CREATE TRIGGER task_events AFTER INSERT OR UPDATE ON app.task
  FOR EACH ROW EXECUTE FUNCTION app.tg_task_events();

CREATE TRIGGER task_audit AFTER INSERT OR UPDATE OR DELETE ON app.task
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit('tenant_id', 'id');

-- ---------------------------------------------------------------------------
-- RLS on task
--   restrictive: tenant, then company scope (API roles only)
--   permissive : participant (opener, assignee, assignment group) or task.read_all
-- Phase 1 engines add permissive policies (e.g. current approver).
-- ---------------------------------------------------------------------------
ALTER TABLE app.task ENABLE ROW LEVEL SECURITY;

CREATE POLICY task_tenant_isolation ON app.task AS RESTRICTIVE FOR ALL TO app_rw, app_worker, app_ro
  USING (tenant_id = (SELECT app.ctx_tenant()))
  WITH CHECK (tenant_id = (SELECT app.ctx_tenant()));

CREATE POLICY task_company_scope ON app.task AS RESTRICTIVE FOR ALL TO app_rw, app_ro
  USING (company_id = ANY ((SELECT app.ctx_companies())::uuid[]))
  WITH CHECK (company_id = ANY ((SELECT app.ctx_companies())::uuid[]));

CREATE POLICY task_participant_read ON app.task FOR SELECT TO app_rw, app_ro
  USING (
    opened_by = (SELECT app.ctx_user())
    OR assigned_to = (SELECT app.ctx_user())
    OR assignment_group_id = ANY ((SELECT app.ctx_groups())::uuid[])
    OR (SELECT app.ctx_has_role('task.read_all')));

CREATE POLICY task_insert ON app.task FOR INSERT TO app_rw
  WITH CHECK (opened_by = (SELECT app.ctx_user()) OR (SELECT app.ctx_has_role('task.create_on_behalf')));

CREATE POLICY task_participant_update ON app.task FOR UPDATE TO app_rw
  USING (
    opened_by = (SELECT app.ctx_user())
    OR assigned_to = (SELECT app.ctx_user())
    OR assignment_group_id = ANY ((SELECT app.ctx_groups())::uuid[])
    OR (SELECT app.ctx_has_role('task.write_all')))
  WITH CHECK (true);

CREATE POLICY task_worker_all ON app.task FOR ALL TO app_worker USING (true) WITH CHECK (true);

-- Runtime roles never hard-delete tasks: removal is soft delete, then the purge job.
GRANT SELECT, INSERT, UPDATE ON app.task TO app_rw;
GRANT SELECT ON app.task TO app_ro;
GRANT SELECT, INSERT, UPDATE, DELETE ON app.task TO app_worker;

-- ---------------------------------------------------------------------------
-- task_text: long description, kept out of task so frequent task updates do
-- not rewrite large values. 1:1 with task, created on demand.
-- ---------------------------------------------------------------------------
CREATE TABLE app.task_text (
  tenant_id    uuid        NOT NULL,
  task_id      uuid        NOT NULL,
  description  text        NOT NULL DEFAULT '',
  version      integer     NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT task_text_pkey PRIMARY KEY (tenant_id, task_id),
  CONSTRAINT task_text_size_ck CHECK (octet_length(description) <= 1048576),
  CONSTRAINT task_text_task_fk FOREIGN KEY (tenant_id, task_id) REFERENCES app.task (tenant_id, id) ON DELETE CASCADE
);
CREATE TRIGGER task_text_timestamps BEFORE INSERT OR UPDATE ON app.task_text
  FOR EACH ROW EXECUTE FUNCTION app.tg_timestamps();
CREATE TRIGGER task_text_version BEFORE UPDATE ON app.task_text
  FOR EACH ROW EXECUTE FUNCTION app.tg_version();
CREATE TRIGGER task_text_keys_immutable BEFORE UPDATE ON app.task_text
  FOR EACH ROW EXECUTE FUNCTION app.tg_immutable_columns('tenant_id', 'task_id');
CREATE TRIGGER task_text_audit AFTER INSERT OR UPDATE OR DELETE ON app.task_text
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit('tenant_id', 'task_id');

ALTER TABLE app.task_text ENABLE ROW LEVEL SECURITY;
CREATE POLICY task_text_tenant_isolation ON app.task_text AS RESTRICTIVE FOR ALL TO app_rw, app_worker, app_ro
  USING (tenant_id = (SELECT app.ctx_tenant())) WITH CHECK (tenant_id = (SELECT app.ctx_tenant()));
-- Visible exactly when the parent task is visible (the subquery runs under task RLS).
CREATE POLICY task_text_follows_task ON app.task_text FOR ALL TO app_rw, app_ro
  USING (EXISTS (SELECT 1 FROM app.task t WHERE t.tenant_id = task_text.tenant_id AND t.id = task_text.task_id))
  WITH CHECK (EXISTS (SELECT 1 FROM app.task t WHERE t.tenant_id = task_text.tenant_id AND t.id = task_text.task_id));
CREATE POLICY task_text_worker_all ON app.task_text FOR ALL TO app_worker USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE ON app.task_text TO app_rw;
GRANT SELECT ON app.task_text TO app_ro;
GRANT SELECT, INSERT, UPDATE, DELETE ON app.task_text TO app_worker;

-- ---------------------------------------------------------------------------
-- Extension table helper. Every module migration that adds a task type calls
--   SELECT app.register_extension_table('app.incident'::regclass);
-- after creating the table with this shape:
--   tenant_id uuid NOT NULL, id uuid NOT NULL,
--   sys_class_name text NOT NULL DEFAULT '<class>' CHECK (sys_class_name = '<class>'),
--   PRIMARY KEY (tenant_id, id),
--   FOREIGN KEY (tenant_id, id, sys_class_name) REFERENCES app.task (tenant_id, id, sys_class_name)
--     ON DELETE CASCADE ON UPDATE RESTRICT
-- The helper verifies that shape and attaches guard, audit and RLS uniformly.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.register_extension_table(p_table regclass) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, app AS $$
DECLARE
  tname  text;
  has_fk boolean;
  has_ck boolean;
  col    text;
BEGIN
  SELECT c.relname INTO STRICT tname FROM pg_class c WHERE c.oid = p_table;

  FOREACH col IN ARRAY ARRAY['tenant_id', 'id', 'sys_class_name'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = p_table AND attname = col AND attnotnull AND NOT attisdropped) THEN
      RAISE EXCEPTION '% must have NOT NULL column %', p_table, col;
    END IF;
  END LOOP;

  SELECT EXISTS (
    SELECT 1 FROM pg_constraint k
     WHERE k.conrelid = p_table AND k.contype = 'f' AND k.confrelid = 'app.task'::regclass
       AND k.confdeltype = 'c'
       AND (SELECT array_agg(a.attname::text ORDER BY a.attname) FROM unnest(k.conkey) u(n)
              JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = u.n)
           = ARRAY['id', 'sys_class_name', 'tenant_id'])
    INTO has_fk;
  IF NOT has_fk THEN
    RAISE EXCEPTION '% needs FK (tenant_id, id, sys_class_name) -> app.task ON DELETE CASCADE', p_table;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM pg_constraint k
     WHERE k.conrelid = p_table AND k.contype = 'c'
       AND pg_get_constraintdef(k.oid) ~ 'sys_class_name = ')
    INTO has_ck;
  IF NOT has_ck THEN
    RAISE EXCEPTION '% needs CHECK (sys_class_name = ''<class>'')', p_table;
  END IF;

  EXECUTE format('CREATE CONSTRAINT TRIGGER %I AFTER DELETE ON %s DEFERRABLE INITIALLY DEFERRED
                  FOR EACH ROW EXECUTE FUNCTION app.tg_extension_row_guard()', tname || '_row_guard', p_table);
  EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %s FOR EACH ROW
                  EXECUTE FUNCTION app.tg_immutable_columns(''tenant_id'', ''id'', ''sys_class_name'')', tname || '_keys_immutable', p_table);
  EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON %s FOR EACH ROW
                  EXECUTE FUNCTION app.tg_audit(''tenant_id'', ''id'')', tname || '_audit', p_table);

  IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = p_table AND attname = 'updated_at' AND NOT attisdropped) THEN
    EXECUTE format('CREATE TRIGGER %I BEFORE INSERT OR UPDATE ON %s FOR EACH ROW EXECUTE FUNCTION app.tg_timestamps()',
                   tname || '_timestamps', p_table);
  END IF;
  IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = p_table AND attname = 'version' AND NOT attisdropped) THEN
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %s FOR EACH ROW EXECUTE FUNCTION app.tg_version()',
                   tname || '_version', p_table);
  END IF;

  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', p_table);
  EXECUTE format($p$CREATE POLICY %I ON %s AS RESTRICTIVE FOR ALL TO app_rw, app_worker, app_ro
                   USING (tenant_id = (SELECT app.ctx_tenant())) WITH CHECK (tenant_id = (SELECT app.ctx_tenant()))$p$,
                 tname || '_tenant_isolation', p_table);
  EXECUTE format($p$CREATE POLICY %I ON %s FOR ALL TO app_rw, app_ro
                   USING (EXISTS (SELECT 1 FROM app.task t WHERE t.tenant_id = %I.tenant_id AND t.id = %I.id))
                   WITH CHECK (EXISTS (SELECT 1 FROM app.task t WHERE t.tenant_id = %I.tenant_id AND t.id = %I.id))$p$,
                 tname || '_follows_task', p_table, tname, tname, tname, tname);
  EXECUTE format('CREATE POLICY %I ON %s FOR ALL TO app_worker USING (true) WITH CHECK (true)',
                 tname || '_worker_all', p_table);
  EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %s TO app_rw', p_table);
  EXECUTE format('GRANT SELECT ON %s TO app_ro', p_table);
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %s TO app_worker', p_table);
END
$$;

-- Down Migration
DROP FUNCTION IF EXISTS app.register_extension_table(regclass);
DROP TABLE IF EXISTS app.task_text;
DROP TABLE IF EXISTS app.task;
DROP FUNCTION IF EXISTS app.tg_task_events();
DROP FUNCTION IF EXISTS app.tg_extension_row_guard();
DROP FUNCTION IF EXISTS app.tg_task_require_extension();
DROP FUNCTION IF EXISTS app.tg_task_hierarchy();
DROP FUNCTION IF EXISTS app.tg_task_lifecycle();
DROP FUNCTION IF EXISTS app.next_number(uuid, text);
DROP TABLE IF EXISTS app.number_sequence;
DROP TABLE IF EXISTS app.class_registry;
DROP TABLE IF EXISTS app.task_priority;
DROP TABLE IF EXISTS app.task_state;
