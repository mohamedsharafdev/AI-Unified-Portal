-- Phase 5 volume on top of scripts/perf/seed.sql (run it after that script):
--   departments with heads and managers (department-head approvals),
--   SLA timers on open tasks, about 5% of them overdue (dashboard),
--   100k Case Workflow requests over 12 services (module report),
--   audit rows for every task creation (activity log).
--   psql -f scripts/perf/seed-phase5.sql <db>
\set ON_ERROR_STOP on
BEGIN;
-- Triggers and foreign keys are off for speed: every row must still satisfy the FKs
-- (scripts/ops/backup-restore-drill.sh fails on a restore if one does not).
SET LOCAL session_replication_role = replica;
SET LOCAL synchronous_commit = off;
SET max_parallel_workers_per_gather = 0;

-- 50 departments per tenant; user n sits in department n % 50; managers: ten reports each.
INSERT INTO app.org_unit (tenant_id, id, name, directory_name)
SELECT t.id, ('00000000-0000-7000-8005-' || lpad((k * 1000 + d)::text, 12, '0'))::uuid, 'Department ' || d, 'Department ' || d
  FROM (VALUES ('00000000-0000-7000-8000-000000000001'::uuid, 1), ('00000000-0000-7000-8000-000000000002'::uuid, 2)) t(id, k),
       generate_series(0, 49) d;
UPDATE app.app_user u
   SET org_unit_id = ('00000000-0000-7000-8005-' || lpad((x.k * 1000 + x.n % 50)::text, 12, '0'))::uuid,
       manager_id = CASE WHEN x.n > 10 THEN ('00000000-0000-7000-8002-' || lpad((x.k * 100000 + x.n / 10)::text, 12, '0'))::uuid END
  FROM (SELECT id, tenant_id, right(id::text, 12)::bigint / 100000 AS k, right(id::text, 12)::bigint % 100000 AS n FROM app.app_user) x
 WHERE x.tenant_id = u.tenant_id AND x.id = u.id;
UPDATE app.org_unit o
   SET head_user_id = (SELECT u.id FROM app.app_user u WHERE u.tenant_id = o.tenant_id AND u.org_unit_id = o.id ORDER BY u.id LIMIT 1);

-- SLA: one calendar per tenant; a running request-level timer on every open task, due 5 days after it opened.
INSERT INTO app.business_calendar (tenant_id, id, code, name, timezone, working_hours, is_default)
SELECT id, id, 'perf', 'Perf', 'Asia/Dubai', '{"mon": [["08:00","16:00"]], "tue": [["08:00","16:00"]], "wed": [["08:00","16:00"]], "thu": [["08:00","16:00"]], "fri": [["08:00","16:00"]]}', true
  FROM app.tenant WHERE slug IN ('perf', 'noise');
INSERT INTO app.task_sla (tenant_id, task_id, scope, calendar_id, target_minutes, warning_percent, state, started_at, due_at, warning_at)
SELECT t.tenant_id, t.id, 'task', t.tenant_id, 2400, 80, 'running', t.created_at,
       -- Most open tasks are long overdue in this synthetic history; keep ~5% overdue, the rest due in the future.
       CASE WHEN right(t.number, 2) IN ('01', '21', '41', '61', '81') THEN t.created_at + interval '1 minute' ELSE now() + interval '3 days' END,
       CASE WHEN right(t.number, 2) IN ('01', '21', '41', '61', '81') THEN t.created_at ELSE now() + interval '2 days' END
  FROM app.task t WHERE t.state = 'open';

-- Case Workflow: tasks whose number ends in 7 become requests for one of 12 services.
INSERT INTO app.service (tenant_id, id, code, sys_class_name)
SELECT t.id, ('00000000-0000-7000-8006-' || lpad((k * 100 + s)::text, 12, '0'))::uuid, 'svc-' || s, 'workflow_case'
  FROM (VALUES ('00000000-0000-7000-8000-000000000001'::uuid, 1), ('00000000-0000-7000-8000-000000000002'::uuid, 2)) t(id, k), generate_series(0, 11) s;
-- One published form per service (form id = version id = service id, for simple joins).
INSERT INTO app.form_definition (tenant_id, id, code, name)
SELECT s.tenant_id, s.id, 'perf-' || s.code, 'Service ' || replace(s.code, 'svc-', '')
  FROM app.service s WHERE s.code LIKE 'svc-%';
INSERT INTO app.form_version (tenant_id, id, form_id, version_no, status, schema, created_by, published_by, published_at)
SELECT s.tenant_id, s.id, s.id, 1, 'published', '{"fields": []}',
       (SELECT id FROM app.app_user u WHERE u.tenant_id = s.tenant_id ORDER BY id LIMIT 1),
       (SELECT id FROM app.app_user u WHERE u.tenant_id = s.tenant_id ORDER BY id DESC LIMIT 1), now()
  FROM app.service s WHERE s.code LIKE 'svc-%';
INSERT INTO app.service_version (tenant_id, id, service_id, version_no, status, name, name_ar, category, form_version_id, created_by, published_by, published_at)
SELECT s.tenant_id, s.id, s.id, 1, 'published', 'Service ' || replace(s.code, 'svc-', ''), 'خدمة ' || replace(s.code, 'svc-', ''), 'Perf', s.id,
       (SELECT id FROM app.app_user u WHERE u.tenant_id = s.tenant_id ORDER BY id LIMIT 1),
       (SELECT id FROM app.app_user u WHERE u.tenant_id = s.tenant_id ORDER BY id DESC LIMIT 1), now()
  FROM app.service s WHERE s.code LIKE 'svc-%';
UPDATE app.task SET sys_class_name = 'workflow_case' WHERE number LIKE '%7';
INSERT INTO app.workflow_case (tenant_id, id, service_id, service_version_id, form_version_id, case_state, outcome, created_at)
SELECT t.tenant_id, t.id, sv.id, sv.id, sv.id,
       CASE WHEN t.state = 'draft' THEN 'draft' WHEN t.closed_at IS NULL THEN 'awaiting_approval' ELSE 'closed' END,
       CASE WHEN t.closed_at IS NULL THEN NULL WHEN right(t.number, 2) = '17' THEN 'rejected' ELSE 'approved' END,
       t.created_at
  FROM app.task t
  JOIN app.service_version sv ON sv.tenant_id = t.tenant_id
   AND sv.id = ('00000000-0000-7000-8006-' || lpad(((CASE WHEN t.tenant_id = '00000000-0000-7000-8000-000000000001' THEN 1 ELSE 2 END) * 100
               + abs(hashtext(t.id::text)) % 12)::text, 12, '0'))::uuid
 WHERE t.sys_class_name = 'workflow_case';
DELETE FROM app.test_dummy d USING app.task t WHERE t.tenant_id = d.tenant_id AND t.id = d.id AND t.sys_class_name = 'workflow_case';

-- Audit: one insert row per task, by its requester (what the trigger writes when the request is created).
INSERT INTO app.sys_audit (occurred_at, tenant_id, actor_id, action, table_name, row_pk, new_data)
SELECT t.created_at, t.tenant_id, t.opened_by, 'insert', 'app.task', jsonb_build_object('tenant_id', t.tenant_id, 'id', t.id),
       jsonb_build_object('number', t.number, 'state', t.state, 'short_description', t.short_description)
  FROM app.task t;

COMMIT;
ANALYZE;
