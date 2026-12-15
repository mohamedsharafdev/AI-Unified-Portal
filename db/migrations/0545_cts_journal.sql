-- Up Migration
-- The memo's journal: every action taken on a memo outside the approval engine, kept for good
-- (the approval engine keeps its own decisions, every round). With the deliveries and who opened
-- what, it is the memo's full record, shown as cards in its tracking.
--   transfer  the author sent it without a workflow, to people, for a purpose
--   sign      the author signed it without a workflow
--   copy      a copy for information, to people (they read it; nothing is asked of them)
--   remind    a reminder to whoever holds it now
--   consult   an opinion asked of someone
--   complete  someone finished their part
-- People in CC follow the memo from the moment it is sent (not only once it is approved): they
-- read it and its tracking, and are told of each step. So do people a copy or a question went to.

SET LOCAL lock_timeout = '5s';

CREATE TABLE app.cts_event (
  id                 uuid        NOT NULL DEFAULT app.uuid_v7(),
  tenant_id          uuid        NOT NULL,
  correspondence_id  uuid        NOT NULL,
  kind               text        NOT NULL,
  actor_id           uuid        NOT NULL,
  people             uuid[]      NOT NULL DEFAULT '{}',
  purpose            text,
  stage_key          text,
  note               text        NOT NULL DEFAULT '',
  at                 timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cts_event_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT cts_event_kind_ck CHECK (kind IN ('transfer', 'sign', 'copy', 'remind', 'consult', 'complete')),
  CONSTRAINT cts_event_purpose_ck CHECK (purpose IS NULL OR purpose IN ('action', 'info', 'signature', 'review')),
  CONSTRAINT cts_event_note_ck CHECK (length(note) <= 2000),
  CONSTRAINT cts_event_people_ck CHECK (cardinality(people) <= 50),
  CONSTRAINT cts_event_correspondence_fk FOREIGN KEY (tenant_id, correspondence_id)
    REFERENCES app.cts_correspondence (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT cts_event_actor_fk FOREIGN KEY (tenant_id, actor_id) REFERENCES app.app_user (tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX cts_event_correspondence_idx ON app.cts_event (tenant_id, correspondence_id, at);
CREATE INDEX cts_event_people_idx ON app.cts_event USING gin (people);
CREATE TRIGGER cts_event_audit AFTER INSERT OR UPDATE OR DELETE ON app.cts_event
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit('tenant_id', 'id');

ALTER TABLE app.cts_event ENABLE ROW LEVEL SECURITY;
CREATE POLICY cts_event_tenant_isolation ON app.cts_event AS RESTRICTIVE FOR ALL TO app_rw, app_worker, app_ro
  USING (tenant_id = (SELECT app.ctx_tenant())) WITH CHECK (tenant_id = (SELECT app.ctx_tenant()));
CREATE POLICY cts_event_worker ON app.cts_event FOR ALL TO app_worker USING (true) WITH CHECK (true);
-- Read by whoever reads the memo; written in their own name only, and never changed.
CREATE POLICY cts_event_read ON app.cts_event FOR SELECT TO app_rw, app_ro USING (app.cts_can_read(tenant_id, correspondence_id));
CREATE POLICY cts_event_write ON app.cts_event FOR INSERT TO app_rw
  WITH CHECK (actor_id = (SELECT app.ctx_user()) AND app.cts_can_read(tenant_id, correspondence_id));
GRANT SELECT, INSERT ON app.cts_event TO app_rw;
GRANT SELECT ON app.cts_event TO app_ro;
GRANT SELECT, INSERT ON app.cts_event TO app_worker;

-- Who reads a memo: as before, plus people in CC once it is sent on its way, and people a copy,
-- a question or a reminder went to.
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
    OR EXISTS (SELECT 1 FROM app.cts_recipient r JOIN app.cts_correspondence c ON c.tenant_id = r.tenant_id AND c.id = r.correspondence_id
                WHERE r.tenant_id = p_tenant AND r.correspondence_id = p_correspondence AND r.kind = 'cc'
                  AND r.user_id = app.ctx_user() AND c.cts_state NOT IN ('draft', 'cancelled'))
    OR EXISTS (SELECT 1 FROM app.cts_event e
                WHERE e.tenant_id = p_tenant AND e.correspondence_id = p_correspondence
                  AND e.kind IN ('copy', 'consult', 'remind') AND app.ctx_user() = ANY (e.people))
    OR (app.ctx_has_role('cts.registrar') AND EXISTS (
          SELECT 1 FROM app.cts_correspondence c
           WHERE c.tenant_id = p_tenant AND c.id = p_correspondence AND c.direction = 'outgoing'
             AND c.cts_state IN ('sent', 'closed') AND c.classification = 'normal')));
$$;

-- The memo's own task fields (author, subject, priority, number) for whoever reads the memo, also
-- when they hold no task of theirs on it yet (CC while it is approved, a copy, the mail clerk).
CREATE FUNCTION app.cts_letter_task(p_tenant uuid, p_correspondence uuid)
RETURNS TABLE (opened_by uuid, priority integer, short_description text, number text, created_at timestamptz, state text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT t.opened_by, t.priority, t.short_description, t.number, t.created_at, t.state
    FROM app.task t
   WHERE t.tenant_id = p_tenant AND t.id = p_correspondence AND t.deleted_at IS NULL
     AND app.cts_can_read(p_tenant, p_correspondence);
$$;
REVOKE ALL ON FUNCTION app.cts_letter_task(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.cts_letter_task(uuid, uuid) TO app_rw, app_ro;

-- The memo's whole record for its tracking, for whoever reads it: every approval round (its
-- stages, approvers, decisions and comments), the copies delivered (read, done), the journal,
-- and when each person first opened the memo or their copy of it.
CREATE FUNCTION app.cts_history(p_tenant uuid, p_correspondence uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT CASE WHEN app.cts_can_read(p_tenant, p_correspondence) THEN jsonb_build_object(
    'stages', coalesce((SELECT i.approval_snapshot -> 'stages' FROM app.approval_instance i
                         WHERE i.tenant_id = p_tenant AND i.task_id = p_correspondence ORDER BY i.created_at DESC LIMIT 1), '[]'::jsonb),
    'steps', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'id', s.id, 'stageKey', s.stage_key, 'stageIndex', s.stage_index, 'round', s.round, 'state', s.state,
               'openedAt', s.opened_at, 'closedAt', s.closed_at,
               'approvers', coalesce((SELECT jsonb_agg(jsonb_build_object('userId', a.user_id, 'pending', a.pending, 'openedAt', a.opened_at) ORDER BY a.user_id)
                                        FROM app.approval_step_approver a WHERE a.tenant_id = s.tenant_id AND a.step_id = s.id), '[]'::jsonb))
             ORDER BY s.round, s.stage_index, s.opened_at)
        FROM app.approval_step s WHERE s.tenant_id = p_tenant AND s.task_id = p_correspondence), '[]'::jsonb),
    'decisions', coalesce((
      SELECT jsonb_agg(jsonb_build_object('stepId', d.step_id, 'actorId', d.actor_id, 'onBehalfOf', d.on_behalf_of,
                                          'decision', d.decision, 'comment', d.comment, 'at', d.decided_at) ORDER BY d.decided_at)
        FROM app.approval_decision d WHERE d.tenant_id = p_tenant AND d.task_id = p_correspondence), '[]'::jsonb),
    'deliveries', coalesce((
      SELECT jsonb_agg(jsonb_build_object('id', d.id, 'userId', t.assigned_to, 'purpose', d.purpose, 'at', t.created_at,
                                          'readAt', d.read_at, 'doneAt', d.done_at, 'doneBy', d.done_by) ORDER BY t.created_at)
        FROM app.cts_delivery d JOIN app.task t ON t.tenant_id = d.tenant_id AND t.id = d.id
       WHERE d.tenant_id = p_tenant AND d.correspondence_id = p_correspondence AND t.deleted_at IS NULL), '[]'::jsonb),
    'events', coalesce((
      SELECT jsonb_agg(jsonb_build_object('id', e.id, 'kind', e.kind, 'actorId', e.actor_id, 'people', to_jsonb(e.people),
                                          'purpose', e.purpose, 'stageKey', e.stage_key, 'note', e.note, 'at', e.at) ORDER BY e.at)
        FROM app.cts_event e WHERE e.tenant_id = p_tenant AND e.correspondence_id = p_correspondence), '[]'::jsonb),
    'opened', coalesce((
      SELECT jsonb_agg(jsonb_build_object('userId', x.user_id, 'taskId', x.task_id, 'at', x.first_seen_at))
        FROM (SELECT s.user_id, p_correspondence AS task_id, s.first_seen_at FROM app.task_seen_by(p_tenant, p_correspondence) s
              UNION ALL
              SELECT s.user_id, d.id, s.first_seen_at FROM app.cts_delivery d CROSS JOIN LATERAL app.task_seen_by(p_tenant, d.id) s
               WHERE d.tenant_id = p_tenant AND d.correspondence_id = p_correspondence) x), '[]'::jsonb)
  ) END;
$$;
REVOKE ALL ON FUNCTION app.cts_history(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.cts_history(uuid, uuid) TO app_rw, app_ro;

-- People who follow a task without acting on it, for notifications ("watchers"): for a memo, the
-- people in its CC and those a copy went to, once it is on its way. Other tasks have none yet.
CREATE FUNCTION app.task_watchers(p_tenant uuid, p_task uuid) RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT r.user_id FROM app.cts_recipient r JOIN app.cts_correspondence c ON c.tenant_id = r.tenant_id AND c.id = r.correspondence_id
   WHERE r.tenant_id = p_tenant AND r.correspondence_id = p_task AND r.kind = 'cc' AND r.user_id IS NOT NULL
     AND c.cts_state NOT IN ('draft', 'cancelled')
  UNION
  SELECT unnest(e.people) FROM app.cts_event e
   WHERE e.tenant_id = p_tenant AND e.correspondence_id = p_task AND e.kind = 'copy';
$$;
REVOKE ALL ON FUNCTION app.task_watchers(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.task_watchers(uuid, uuid) TO app_rw, app_worker;

-- Down Migration
DROP FUNCTION IF EXISTS app.task_watchers(uuid, uuid);
DROP FUNCTION IF EXISTS app.cts_history(uuid, uuid);
DROP FUNCTION IF EXISTS app.cts_letter_task(uuid, uuid);
DROP TABLE IF EXISTS app.cts_event;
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
