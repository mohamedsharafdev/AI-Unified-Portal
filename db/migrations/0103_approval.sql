-- Up Migration
-- Approval engine. Definitions (versioned JSON: stages, approver rules,
-- conditions) are separate from execution (instance, steps, approvers,
-- decisions). The engine knows only task_id; it never reads extension tables.

SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- Definitions
-- ---------------------------------------------------------------------------
CREATE TABLE app.approval_definition (
  id          uuid        NOT NULL DEFAULT app.uuid_v7(),
  tenant_id   uuid        NOT NULL,
  code        text        NOT NULL,
  name        text        NOT NULL,
  active      boolean     NOT NULL DEFAULT true,
  version     integer     NOT NULL DEFAULT 1,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT approval_definition_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT approval_definition_code_uk UNIQUE (tenant_id, code),
  CONSTRAINT approval_definition_code_ck CHECK (code ~ '^[a-z][a-z0-9_.-]{1,99}$'),
  CONSTRAINT approval_definition_tenant_fk FOREIGN KEY (tenant_id) REFERENCES app.tenant (id) ON DELETE RESTRICT
);

CREATE TABLE app.approval_definition_version (
  id             uuid        NOT NULL DEFAULT app.uuid_v7(),
  tenant_id      uuid        NOT NULL,
  definition_id  uuid        NOT NULL,
  version_no     integer     NOT NULL,
  status         text        NOT NULL DEFAULT 'draft',
  -- Validated by the engine on save and publish (stages, approver rules, conditions).
  spec           jsonb       NOT NULL,
  published_at   timestamptz,
  published_by   uuid,
  retired_at     timestamptz,
  created_by     uuid        NOT NULL,
  version        integer     NOT NULL DEFAULT 1,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT approval_definition_version_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT approval_definition_version_no_uk UNIQUE (tenant_id, definition_id, version_no),
  CONSTRAINT approval_definition_version_status_ck CHECK (status IN ('draft', 'published', 'retired')),
  CONSTRAINT approval_definition_version_spec_ck CHECK (jsonb_typeof(spec -> 'stages') = 'array' AND jsonb_array_length(spec -> 'stages') >= 1),
  CONSTRAINT approval_definition_version_published_ck CHECK ((status = 'draft') = (published_at IS NULL) AND (published_at IS NULL) = (published_by IS NULL)),
  CONSTRAINT approval_definition_version_maker_checker_ck CHECK (published_by IS NULL OR published_by <> created_by),
  CONSTRAINT approval_definition_version_def_fk FOREIGN KEY (tenant_id, definition_id) REFERENCES app.approval_definition (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT approval_definition_version_created_by_fk FOREIGN KEY (tenant_id, created_by) REFERENCES app.app_user (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT approval_definition_version_published_by_fk FOREIGN KEY (tenant_id, published_by) REFERENCES app.app_user (tenant_id, id) ON DELETE RESTRICT
);

-- A service may require an approval flow (NULL = no approval, e.g. ITSM incidents).
ALTER TABLE app.service_version ADD COLUMN approval_definition_version_id uuid;
ALTER TABLE app.service_version ADD CONSTRAINT service_version_approval_fk
  FOREIGN KEY (tenant_id, approval_definition_version_id)
  REFERENCES app.approval_definition_version (tenant_id, id) ON DELETE RESTRICT;

-- ---------------------------------------------------------------------------
-- Delegation: time-boxed, one hop (a delegate's own delegations are not followed).
-- ---------------------------------------------------------------------------
CREATE TABLE app.delegation (
  id             uuid        NOT NULL DEFAULT app.uuid_v7(),
  tenant_id      uuid        NOT NULL,
  delegator_id   uuid        NOT NULL,
  delegate_id    uuid        NOT NULL,
  valid          tstzrange   NOT NULL,
  reason         text        NOT NULL DEFAULT '',
  -- NULL while active; set when the delegator ends it early.
  revoked_at     timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT delegation_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT delegation_self_ck CHECK (delegator_id <> delegate_id),
  CONSTRAINT delegation_range_ck CHECK (NOT isempty(valid) AND lower_inc(valid) AND NOT upper_inf(valid) AND NOT lower_inf(valid)),
  CONSTRAINT delegation_max_length_ck CHECK (upper(valid) - lower(valid) <= interval '366 days'),
  CONSTRAINT delegation_no_overlap EXCLUDE USING gist (tenant_id WITH =, delegator_id WITH =, valid WITH &&) WHERE (revoked_at IS NULL),
  CONSTRAINT delegation_delegator_fk FOREIGN KEY (tenant_id, delegator_id) REFERENCES app.app_user (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT delegation_delegate_fk FOREIGN KEY (tenant_id, delegate_id) REFERENCES app.app_user (tenant_id, id) ON DELETE CASCADE
);
-- "Whose work can I act on right now?"
CREATE INDEX delegation_delegate_idx ON app.delegation USING gist (tenant_id, delegate_id, valid) WHERE revoked_at IS NULL;

CREATE TRIGGER delegation_keys_immutable BEFORE UPDATE ON app.delegation
  FOR EACH ROW EXECUTE FUNCTION app.tg_immutable_columns('id', 'tenant_id', 'delegator_id', 'delegate_id', 'valid', 'created_at');
CREATE TRIGGER delegation_audit AFTER INSERT OR UPDATE OR DELETE ON app.delegation
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit('tenant_id', 'id');

-- Users the current user may act for at time p_at (themselves excluded).
CREATE OR REPLACE FUNCTION app.delegators_of(p_tenant uuid, p_user uuid, p_at timestamptz) RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT coalesce(array_agg(d.delegator_id), '{}')
    FROM app.delegation d
   WHERE d.tenant_id = p_tenant AND d.delegate_id = p_user AND d.revoked_at IS NULL AND d.valid @> p_at;
$$;

-- ---------------------------------------------------------------------------
-- Execution
-- ---------------------------------------------------------------------------
CREATE TABLE app.approval_instance (
  id                     uuid        NOT NULL DEFAULT app.uuid_v7(),
  tenant_id              uuid        NOT NULL,
  task_id                uuid        NOT NULL,
  definition_version_id  uuid        NOT NULL,
  requester_id           uuid        NOT NULL,
  state                  text        NOT NULL DEFAULT 'running',
  -- Index into approval_snapshot.stages of the open (or last) stage.
  current_stage          integer     NOT NULL DEFAULT 0,
  round                  integer     NOT NULL DEFAULT 1,
  -- Data the conditions were evaluated on at submit (form data, amount, ...).
  context                jsonb       NOT NULL DEFAULT '{}'::jsonb,
  -- Stages that apply and their resolved approvers, frozen at submit.
  approval_snapshot      jsonb       NOT NULL,
  -- NULL until the instance reaches approved / rejected / cancelled.
  completed_at           timestamptz,
  version                integer     NOT NULL DEFAULT 1,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT approval_instance_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT approval_instance_task_uk UNIQUE (tenant_id, task_id),
  CONSTRAINT approval_instance_state_ck CHECK (state IN ('running', 'returned', 'approved', 'rejected', 'cancelled')),
  CONSTRAINT approval_instance_completed_ck CHECK ((state IN ('approved', 'rejected', 'cancelled')) = (completed_at IS NOT NULL)),
  CONSTRAINT approval_instance_stage_ck CHECK (current_stage >= 0 AND round >= 1),
  CONSTRAINT approval_instance_snapshot_ck CHECK (jsonb_typeof(approval_snapshot -> 'stages') = 'array'),
  CONSTRAINT approval_instance_task_fk FOREIGN KEY (tenant_id, task_id) REFERENCES app.task (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT approval_instance_def_fk FOREIGN KEY (tenant_id, definition_version_id) REFERENCES app.approval_definition_version (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT approval_instance_requester_fk FOREIGN KEY (tenant_id, requester_id) REFERENCES app.app_user (tenant_id, id) ON DELETE RESTRICT
);

CREATE TABLE app.approval_step (
  id            uuid        NOT NULL DEFAULT app.uuid_v7(),
  tenant_id     uuid        NOT NULL,
  instance_id   uuid        NOT NULL,
  task_id       uuid        NOT NULL,
  stage_index   integer     NOT NULL,
  stage_key     text        NOT NULL,
  round         integer     NOT NULL,
  rule          text        NOT NULL,
  state         text        NOT NULL DEFAULT 'open',
  opened_at     timestamptz NOT NULL DEFAULT now(),
  -- NULL while open.
  closed_at     timestamptz,
  -- NULL until the SLA engine escalates this step.
  escalated_at  timestamptz,
  version       integer     NOT NULL DEFAULT 1,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT approval_step_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT approval_step_rule_ck CHECK (rule IN ('any', 'all')),
  CONSTRAINT approval_step_state_ck CHECK (state IN ('open', 'approved', 'rejected', 'returned', 'cancelled')),
  CONSTRAINT approval_step_closed_ck CHECK ((state = 'open') = (closed_at IS NULL)),
  CONSTRAINT approval_step_instance_fk FOREIGN KEY (tenant_id, instance_id) REFERENCES app.approval_instance (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT approval_step_task_fk FOREIGN KEY (tenant_id, task_id) REFERENCES app.task (tenant_id, id) ON DELETE CASCADE
);
-- At most one open step per instance.
CREATE UNIQUE INDEX approval_step_one_open_uk ON app.approval_step (tenant_id, instance_id) WHERE state = 'open';
CREATE INDEX approval_step_instance_idx ON app.approval_step (tenant_id, instance_id, round, stage_index);

-- One row per approver of a step. pending is true while the step is open and
-- this approver has not decided: it drives the Inbox.
CREATE TABLE app.approval_step_approver (
  tenant_id    uuid        NOT NULL,
  step_id      uuid        NOT NULL,
  user_id      uuid        NOT NULL,
  task_id      uuid        NOT NULL,
  pending      boolean     NOT NULL DEFAULT true,
  -- 'snapshot' at submit, 'escalation' added by SLA escalation, 'reassigned' by a delegate action.
  source       text        NOT NULL DEFAULT 'snapshot',
  opened_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT approval_step_approver_pkey PRIMARY KEY (tenant_id, step_id, user_id),
  CONSTRAINT approval_step_approver_source_ck CHECK (source IN ('snapshot', 'escalation', 'reassigned')),
  CONSTRAINT approval_step_approver_step_fk FOREIGN KEY (tenant_id, step_id) REFERENCES app.approval_step (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT approval_step_approver_user_fk FOREIGN KEY (tenant_id, user_id) REFERENCES app.app_user (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT approval_step_approver_task_fk FOREIGN KEY (tenant_id, task_id) REFERENCES app.task (tenant_id, id) ON DELETE CASCADE
);
-- Inbox: pending items for a user (and for the users they act for), newest first.
CREATE INDEX approval_step_approver_inbox_idx ON app.approval_step_approver (tenant_id, user_id, opened_at DESC, step_id)
  WHERE pending;
-- Task visibility for approvers (any time, also after decision).
CREATE INDEX approval_step_approver_task_idx ON app.approval_step_approver (tenant_id, task_id, user_id);
-- Tasks an approver can read (all rows; the inbox index is pending-only).
CREATE INDEX approval_step_approver_user_task_idx ON app.approval_step_approver (tenant_id, user_id, task_id);

CREATE TABLE app.approval_decision (
  id              uuid        NOT NULL DEFAULT app.uuid_v7(),
  tenant_id       uuid        NOT NULL,
  instance_id     uuid        NOT NULL,
  step_id         uuid        NOT NULL,
  task_id         uuid        NOT NULL,
  actor_id        uuid        NOT NULL,
  -- The approver the actor stood in for (delegation). NULL when acting as themselves.
  on_behalf_of    uuid,
  decision        text        NOT NULL,
  comment         text        NOT NULL DEFAULT '',
  -- Target of a 'reassign' decision. NULL for every other decision.
  reassigned_to   uuid,
  decided_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT approval_decision_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT approval_decision_kind_ck CHECK (decision IN ('approve', 'reject', 'return', 'reassign', 'comment')),
  CONSTRAINT approval_decision_reassign_ck CHECK ((decision = 'reassign') = (reassigned_to IS NOT NULL)),
  CONSTRAINT approval_decision_comment_ck CHECK (length(comment) <= 4000),
  CONSTRAINT approval_decision_step_fk FOREIGN KEY (tenant_id, step_id) REFERENCES app.approval_step (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT approval_decision_instance_fk FOREIGN KEY (tenant_id, instance_id) REFERENCES app.approval_instance (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT approval_decision_task_fk FOREIGN KEY (tenant_id, task_id) REFERENCES app.task (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT approval_decision_actor_fk FOREIGN KEY (tenant_id, actor_id) REFERENCES app.app_user (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT approval_decision_behalf_fk FOREIGN KEY (tenant_id, on_behalf_of) REFERENCES app.app_user (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT approval_decision_reassigned_fk FOREIGN KEY (tenant_id, reassigned_to) REFERENCES app.app_user (tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX approval_decision_task_idx ON app.approval_decision (tenant_id, task_id, decided_at);
CREATE INDEX approval_decision_step_idx ON app.approval_decision (tenant_id, step_id);

-- Decisions are a permanent record.
CREATE TRIGGER approval_decision_no_update BEFORE UPDATE OR DELETE ON app.approval_decision
  FOR EACH ROW WHEN (pg_trigger_depth() < 1) EXECUTE FUNCTION app.tg_audit_immutable();

-- Integrity of every decision, enforced in the database so no code path can skip it:
--   * the step is open and belongs to the instance and task;
--   * the actor is a pending approver, or acts for one through an active delegation;
--   * separation of duties: neither the actor nor the person they act for is the requester.
CREATE OR REPLACE FUNCTION app.tg_approval_decision_check() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  s  app.approval_step%ROWTYPE;
  i  app.approval_instance%ROWTYPE;
  approver uuid := coalesce(NEW.on_behalf_of, NEW.actor_id);
BEGIN
  SELECT * INTO s FROM app.approval_step WHERE tenant_id = NEW.tenant_id AND id = NEW.step_id;
  SELECT * INTO i FROM app.approval_instance WHERE tenant_id = NEW.tenant_id AND id = NEW.instance_id;
  IF s.instance_id IS DISTINCT FROM NEW.instance_id OR s.task_id IS DISTINCT FROM NEW.task_id OR i.task_id IS DISTINCT FROM NEW.task_id THEN
    RAISE EXCEPTION 'decision does not match its step, instance and task'
      USING ERRCODE = '23514', CONSTRAINT = 'approval_decision_consistent';
  END IF;
  IF s.state <> 'open' THEN
    RAISE EXCEPTION 'step % is %', s.id, s.state USING ERRCODE = '23514', CONSTRAINT = 'approval_decision_step_open';
  END IF;

  IF NEW.decision <> 'comment' THEN
    IF NEW.actor_id = i.requester_id OR approver = i.requester_id THEN
      RAISE EXCEPTION 'separation of duties: the requester cannot decide on their own request'
        USING ERRCODE = '42501', CONSTRAINT = 'approval_separation_of_duties';
    END IF;
    IF EXISTS (SELECT 1 FROM app.delegation d
                WHERE d.tenant_id = NEW.tenant_id AND d.delegator_id = i.requester_id AND d.delegate_id = NEW.actor_id
                  AND d.revoked_at IS NULL AND d.valid @> NEW.decided_at) THEN
      RAISE EXCEPTION 'separation of duties: a delegate of the requester cannot decide on the requester''s request'
        USING ERRCODE = '42501', CONSTRAINT = 'approval_separation_of_duties';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM app.approval_step_approver a
                    WHERE a.tenant_id = NEW.tenant_id AND a.step_id = NEW.step_id AND a.user_id = approver AND a.pending) THEN
      RAISE EXCEPTION 'user is not a pending approver of this step'
        USING ERRCODE = '42501', CONSTRAINT = 'approval_decision_not_approver';
    END IF;
    IF NEW.on_behalf_of IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM app.delegation d
          WHERE d.tenant_id = NEW.tenant_id AND d.delegator_id = NEW.on_behalf_of AND d.delegate_id = NEW.actor_id
            AND d.revoked_at IS NULL AND d.valid @> NEW.decided_at) THEN
      RAISE EXCEPTION 'no active delegation from % to %', NEW.on_behalf_of, NEW.actor_id
        USING ERRCODE = '42501', CONSTRAINT = 'approval_decision_no_delegation';
    END IF;
    IF NEW.decision = 'reassign' AND NEW.reassigned_to = i.requester_id THEN
      RAISE EXCEPTION 'separation of duties: a step cannot be reassigned to the requester'
        USING ERRCODE = '42501', CONSTRAINT = 'approval_separation_of_duties';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER approval_decision_check BEFORE INSERT ON app.approval_decision
  FOR EACH ROW EXECUTE FUNCTION app.tg_approval_decision_check();

-- The requester can never be an approver of their own request.
CREATE OR REPLACE FUNCTION app.tg_approval_approver_check() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.approval_step s JOIN app.approval_instance i ON i.tenant_id = s.tenant_id AND i.id = s.instance_id
              WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.step_id AND i.requester_id = NEW.user_id) THEN
    RAISE EXCEPTION 'separation of duties: the requester cannot be an approver of their own request'
      USING ERRCODE = '42501', CONSTRAINT = 'approval_separation_of_duties';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER approval_step_approver_check BEFORE INSERT OR UPDATE OF user_id ON app.approval_step_approver
  FOR EACH ROW EXECUTE FUNCTION app.tg_approval_approver_check();

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['approval_definition', 'approval_definition_version', 'approval_instance', 'approval_step'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE INSERT OR UPDATE ON app.%I FOR EACH ROW EXECUTE FUNCTION app.tg_timestamps()', t || '_timestamps', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON app.%I FOR EACH ROW EXECUTE FUNCTION app.tg_version()', t || '_version', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['approval_definition', 'approval_definition_version', 'approval_instance', 'approval_step', 'approval_decision'] LOOP
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON app.%I FOR EACH ROW EXECUTE FUNCTION app.tg_audit(''tenant_id'', ''id'')', t || '_audit', t);
  END LOOP;
END
$$;
CREATE TRIGGER approval_step_approver_audit AFTER INSERT OR UPDATE OR DELETE ON app.approval_step_approver
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit('tenant_id', 'step_id', 'user_id');
CREATE TRIGGER approval_definition_version_frozen BEFORE UPDATE OR DELETE ON app.approval_definition_version
  FOR EACH ROW EXECUTE FUNCTION app.tg_definition_version_guard();
CREATE TRIGGER approval_instance_keys_immutable BEFORE UPDATE ON app.approval_instance
  FOR EACH ROW EXECUTE FUNCTION app.tg_immutable_columns('id', 'tenant_id', 'task_id', 'definition_version_id', 'requester_id', 'approval_snapshot');

-- ---------------------------------------------------------------------------
-- Visibility. An approver (or someone acting for one) can see the task.
-- SECURITY DEFINER avoids recursive RLS between task and approver tables.
-- ---------------------------------------------------------------------------
-- The set of tasks the current user approves (directly or as a delegate) is
-- computed once per query, and the policy tests membership with an
-- uncorrelated IN, which PostgreSQL runs as a hashed subplan. A per-row
-- function call here cost 19 s on 1M tasks (see docs/db/explain-baselines.md).
CREATE OR REPLACE FUNCTION app.approver_task_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT DISTINCT a.task_id
    FROM app.approval_step_approver a
   WHERE a.tenant_id = app.ctx_tenant()
     AND a.user_id = ANY (app.ctx_user() || app.delegators_of(app.ctx_tenant(), app.ctx_user(), now()));
$$;
GRANT EXECUTE ON FUNCTION app.approver_task_ids(), app.delegators_of(uuid, uuid, timestamptz) TO app_rw, app_worker, app_ro;

CREATE POLICY task_approver_read ON app.task FOR SELECT TO app_rw, app_ro
  USING (id IN (SELECT app.approver_task_ids()));

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['approval_definition', 'approval_definition_version', 'delegation', 'approval_instance',
                           'approval_step', 'approval_step_approver', 'approval_decision'] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY %I ON app.%I AS RESTRICTIVE FOR ALL TO app_rw, app_worker, app_ro
                     USING (tenant_id = (SELECT app.ctx_tenant())) WITH CHECK (tenant_id = (SELECT app.ctx_tenant()))$p$,
                   t || '_tenant_isolation', t);
    EXECUTE format('CREATE POLICY %I ON app.%I FOR ALL TO app_worker USING (true) WITH CHECK (true)', t || '_worker_all', t);
    EXECUTE format('GRANT SELECT ON app.%I TO app_rw, app_worker, app_ro', t);
  END LOOP;
END
$$;

-- Definitions: readable in the tenant; written by catalog admins (Studio publisher in Phase 3).
CREATE POLICY approval_definition_read ON app.approval_definition FOR SELECT TO app_rw, app_ro USING (true);
CREATE POLICY approval_definition_version_read ON app.approval_definition_version FOR SELECT TO app_rw, app_ro USING (true);
CREATE POLICY approval_definition_admin ON app.approval_definition FOR ALL TO app_rw
  USING ((SELECT app.ctx_has_role('platform.catalog_admin'))) WITH CHECK ((SELECT app.ctx_has_role('platform.catalog_admin')));
CREATE POLICY approval_definition_version_admin ON app.approval_definition_version FOR ALL TO app_rw
  USING ((SELECT app.ctx_has_role('platform.catalog_admin'))) WITH CHECK ((SELECT app.ctx_has_role('platform.catalog_admin')));
GRANT INSERT, UPDATE, DELETE ON app.approval_definition, app.approval_definition_version TO app_rw, app_worker;

-- Delegation: users manage their own; delegates see delegations to them.
CREATE POLICY delegation_own ON app.delegation FOR SELECT TO app_rw, app_ro
  USING (delegator_id = (SELECT app.ctx_user()) OR delegate_id = (SELECT app.ctx_user())
         OR (SELECT app.ctx_has_role('platform.delegation_admin')));
CREATE POLICY delegation_insert ON app.delegation FOR INSERT TO app_rw
  WITH CHECK (delegator_id = (SELECT app.ctx_user()) OR (SELECT app.ctx_has_role('platform.delegation_admin')));
CREATE POLICY delegation_revoke ON app.delegation FOR UPDATE TO app_rw
  USING (delegator_id = (SELECT app.ctx_user()) OR (SELECT app.ctx_has_role('platform.delegation_admin')))
  WITH CHECK (true);
GRANT INSERT, UPDATE ON app.delegation TO app_rw, app_worker;

-- Execution rows: visible when the task is visible or the user is (or acts for) an approver.
-- Writes happen only in the approval engine; decisions are additionally checked by trigger.
CREATE POLICY approval_instance_read ON app.approval_instance FOR SELECT TO app_rw, app_ro
  USING (EXISTS (SELECT 1 FROM app.task t WHERE t.tenant_id = approval_instance.tenant_id AND t.id = approval_instance.task_id));
CREATE POLICY approval_step_read ON app.approval_step FOR SELECT TO app_rw, app_ro
  USING (EXISTS (SELECT 1 FROM app.task t WHERE t.tenant_id = approval_step.tenant_id AND t.id = approval_step.task_id));
CREATE POLICY approval_step_approver_read ON app.approval_step_approver FOR SELECT TO app_rw, app_ro
  USING (user_id = (SELECT app.ctx_user())
         OR user_id = ANY (app.delegators_of(tenant_id, (SELECT app.ctx_user()), now()))
         OR EXISTS (SELECT 1 FROM app.task t WHERE t.tenant_id = approval_step_approver.tenant_id AND t.id = approval_step_approver.task_id));
CREATE POLICY approval_decision_read ON app.approval_decision FOR SELECT TO app_rw, app_ro
  USING (EXISTS (SELECT 1 FROM app.task t WHERE t.tenant_id = approval_decision.tenant_id AND t.id = approval_decision.task_id));

CREATE POLICY approval_instance_write ON app.approval_instance FOR ALL TO app_rw USING (true) WITH CHECK (true);
CREATE POLICY approval_step_write ON app.approval_step FOR ALL TO app_rw USING (true) WITH CHECK (true);
CREATE POLICY approval_step_approver_write ON app.approval_step_approver FOR ALL TO app_rw USING (true) WITH CHECK (true);
CREATE POLICY approval_decision_insert ON app.approval_decision FOR INSERT TO app_rw
  WITH CHECK (actor_id = (SELECT app.ctx_user()));
GRANT INSERT, UPDATE ON app.approval_instance, app.approval_step, app.approval_step_approver TO app_rw, app_worker;
GRANT INSERT ON app.approval_decision TO app_rw, app_worker;

-- Down Migration
DROP POLICY IF EXISTS task_approver_read ON app.task;
DROP FUNCTION IF EXISTS app.approver_task_ids();
DROP TABLE IF EXISTS app.approval_decision;
DROP TABLE IF EXISTS app.approval_step_approver;
DROP TABLE IF EXISTS app.approval_step;
DROP TABLE IF EXISTS app.approval_instance;
DROP FUNCTION IF EXISTS app.tg_approval_approver_check();
DROP FUNCTION IF EXISTS app.tg_approval_decision_check();
DROP FUNCTION IF EXISTS app.delegators_of(uuid, uuid, timestamptz);
DROP TABLE IF EXISTS app.delegation;
ALTER TABLE app.service_version DROP CONSTRAINT IF EXISTS service_version_approval_fk;
ALTER TABLE app.service_version DROP COLUMN IF EXISTS approval_definition_version_id;
DROP TABLE IF EXISTS app.approval_definition_version;
DROP TABLE IF EXISTS app.approval_definition;
