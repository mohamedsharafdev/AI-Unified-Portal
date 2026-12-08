-- Synthetic volume for EXPLAIN baselines (never run against a real database).
-- Usage (superuser, on a scratch database migrated with db/migrations and
-- db/test-migrations/test_dummy.sql):
--   psql -v tasks=1000000 -v noise=200000 -f scripts/perf/seed.sql <db>
-- Triggers are bypassed (session_replication_role = replica) for load speed,
-- so the script fills derived data (numbers, task_search) itself.
\set ON_ERROR_STOP on
SET session_replication_role = replica;
SET synchronous_commit = off;
-- uuid_v7() keeps per-session state, so keep the generating statements serial.
SET max_parallel_workers_per_gather = 0;

CREATE TEMP TABLE words (i int, w text);
INSERT INTO words VALUES
  (0,'printer'),(1,'laptop'),(2,'access'),(3,'password'),(4,'invoice'),(5,'vpn'),(6,'monitor'),(7,'contract'),
  (8,'payroll'),(9,'training'),(10,'طابعة'),(11,'حاسوب'),(12,'صلاحية'),(13,'فاتورة'),(14,'عقد'),(15,'إجازة');

-- Tenants: 'perf' carries the measured volume, 'noise' proves RLS keeps it out of plans.
INSERT INTO app.tenant (id, slug, name) VALUES
  ('00000000-0000-7000-8000-000000000001', 'perf', 'Perf'), ('00000000-0000-7000-8000-000000000002', 'noise', 'Noise');
INSERT INTO app.company (tenant_id, id, code, name)
SELECT t, ('00000000-0000-7000-8001-' || lpad((k * 10 + c)::text, 12, '0'))::uuid, 'C' || c, 'Company ' || c
  FROM (VALUES ('00000000-0000-7000-8000-000000000001'::uuid, 1), ('00000000-0000-7000-8000-000000000002'::uuid, 2)) v(t, k),
       generate_series(1, 3) c;
INSERT INTO app.app_user (tenant_id, id, external_id, email, display_name)
SELECT t, ('00000000-0000-7000-8002-' || lpad((k * 100000 + u)::text, 12, '0'))::uuid, 'u' || u, 'u' || u || '@t' || k || '.example', 'User ' || u
  FROM (VALUES ('00000000-0000-7000-8000-000000000001'::uuid, 1, 5000), ('00000000-0000-7000-8000-000000000002'::uuid, 2, 1000)) v(t, k, n),
       LATERAL generate_series(1, n) u;
INSERT INTO app.app_user_company (tenant_id, user_id, company_id)
SELECT u.tenant_id, u.id, c.id FROM app.app_user u JOIN app.company c ON c.tenant_id = u.tenant_id;

-- Tasks. created_at spread over two years; ~2% drafts, ~40% open, the rest closed.
INSERT INTO app.task (tenant_id, id, company_id, number, sys_class_name, opened_by, state, priority, short_description,
                      created_at, updated_at, closed_at)
SELECT v.t,
       app.uuid_v7(),
       ('00000000-0000-7000-8001-' || lpad((v.k * 10 + 1 + g % 3)::text, 12, '0'))::uuid,
       CASE WHEN g % 50 = 0 THEN NULL ELSE 'TST' || lpad(g::text, 8, '0') END,
       'test_dummy',
       ('00000000-0000-7000-8002-' || lpad((v.k * 100000 + 1 + g % v.users)::text, 12, '0'))::uuid,
       CASE WHEN g % 50 = 0 THEN 'draft' WHEN g % 5 IN (1, 2) THEN 'open' ELSE 'closed' END,
       1 + g % 5,
       initcap(w1.w) || ' ' || w2.w || ' request ' || g,
       now() - make_interval(secs => (v.n - g) * (63072000.0 / v.n)),
       now() - make_interval(secs => (v.n - g) * (63072000.0 / v.n)),
       CASE WHEN g % 50 <> 0 AND g % 5 NOT IN (1, 2) THEN now() - make_interval(secs => (v.n - g) * (63072000.0 / v.n)) + interval '2 days' END
  FROM (VALUES ('00000000-0000-7000-8000-000000000001'::uuid, 1, :tasks, 5000), ('00000000-0000-7000-8000-000000000002'::uuid, 2, :noise, 1000)) v(t, k, n, users),
       LATERAL generate_series(1, v.n) g
  JOIN words w1 ON w1.i = g % 16
  JOIN words w2 ON w2.i = (g / 16) % 16;
-- closed_at must not precede created_at (task_closed_ck): clamp the last two days.
UPDATE app.task SET closed_at = greatest(closed_at, created_at) WHERE closed_at IS NOT NULL AND closed_at < created_at;

INSERT INTO app.test_dummy (tenant_id, id) SELECT tenant_id, id FROM app.task;
INSERT INTO app.task_search (tenant_id, task_id, number, document, company_id, opened_by, assigned_to, assignment_group_id, created_at, deleted_at)
SELECT tenant_id, id, number, app.task_search_document(number, short_description, NULL),
       company_id, opened_by, assigned_to, assignment_group_id, created_at, deleted_at
  FROM app.task;

-- Approvals: every 10th task, one step, one approver; open tasks keep their step pending.
INSERT INTO app.approval_definition (tenant_id, id, code, name)
SELECT id, id, 'perf', 'Perf' FROM app.tenant WHERE slug IN ('perf', 'noise');
INSERT INTO app.approval_definition_version (tenant_id, id, definition_id, version_no, status, spec, published_at, published_by, created_by)
SELECT t.id, t.id, t.id, 1, 'published', '{"stages": [{"key": "mgr", "name": "Manager", "approvers": [{"type": "manager_of_requester"}]}]}', now(),
       (SELECT id FROM app.app_user u WHERE u.tenant_id = t.id ORDER BY id LIMIT 1),
       (SELECT id FROM app.app_user u WHERE u.tenant_id = t.id ORDER BY id DESC LIMIT 1)
  FROM app.tenant t WHERE slug IN ('perf', 'noise');
CREATE TEMP TABLE appr AS
SELECT t.tenant_id, t.id AS task_id, t.opened_by, t.created_at, t.state, app.uuid_v7() AS instance_id, app.uuid_v7() AS step_id,
       row_number() OVER (PARTITION BY t.tenant_id ORDER BY t.id) AS rn
  -- Numbers ending 1 or 3: half are open tasks (pending steps), half closed.
  FROM app.task t WHERE t.number IS NOT NULL AND right(t.number, 1) IN ('1', '3');
INSERT INTO app.approval_instance (tenant_id, id, task_id, definition_version_id, requester_id, state, approval_snapshot, created_at, completed_at)
SELECT tenant_id, instance_id, task_id, tenant_id, opened_by, CASE WHEN state = 'open' THEN 'running' ELSE 'approved' END,
       '{"stages": [{"key": "mgr"}]}', created_at, CASE WHEN state = 'open' THEN NULL ELSE created_at + interval '1 day' END
  FROM appr;
INSERT INTO app.approval_step (tenant_id, id, instance_id, task_id, stage_index, stage_key, round, rule, state, opened_at, closed_at)
SELECT tenant_id, step_id, instance_id, task_id, 0, 'mgr', 1, 'any', CASE WHEN state = 'open' THEN 'open' ELSE 'approved' END,
       created_at, CASE WHEN state = 'open' THEN NULL ELSE created_at + interval '1 day' END
  FROM appr;
-- 200 approvers per tenant: each heavy approver has ~500 steps, ~200 pending.
INSERT INTO app.approval_step_approver (tenant_id, step_id, user_id, task_id, pending, opened_at)
SELECT a.tenant_id, a.step_id, u.id, a.task_id, a.state = 'open', a.created_at
  FROM appr a
  JOIN LATERAL (SELECT id FROM app.app_user x WHERE x.tenant_id = a.tenant_id ORDER BY id OFFSET (a.rn % 200) LIMIT 1) u ON true;

RESET session_replication_role;
ANALYZE;
