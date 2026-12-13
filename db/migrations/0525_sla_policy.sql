-- Up Migration
-- Named deadlines (SLA policies) in the Studio's shared library: defined once ("Standard: 8 working
-- hours, warn at 75%, escalate to the requester's manager") and picked by name on any approval stage,
-- in Case, CTS or any later module. A stage that names a policy takes its time, warning and
-- escalation when a request starts its approval; editing the policy changes every stage that uses it
-- from the next request on. Studio admins (tenant-wide) edit them; everyone in the tenant reads them.

SET LOCAL lock_timeout = '5s';

CREATE TABLE app.sla_policy (
  id              uuid        NOT NULL DEFAULT app.uuid_v7(),
  tenant_id       uuid        NOT NULL,
  name            text        NOT NULL,
  name_ar         text,
  target_minutes  integer     NOT NULL,
  warning_percent integer     NOT NULL DEFAULT 75,
  -- Approver rules (as in a stage's escalation) added when the deadline passes; NULL = reminder only.
  escalation      jsonb,
  active          boolean     NOT NULL DEFAULT true,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  version         integer     NOT NULL DEFAULT 1,
  CONSTRAINT sla_policy_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT sla_policy_name_uk UNIQUE (tenant_id, name),
  CONSTRAINT sla_policy_name_ck CHECK (length(btrim(name)) BETWEEN 1 AND 100 AND (name_ar IS NULL OR length(btrim(name_ar)) BETWEEN 1 AND 100)),
  CONSTRAINT sla_policy_target_ck CHECK (target_minutes BETWEEN 1 AND 525600),
  CONSTRAINT sla_policy_warning_ck CHECK (warning_percent BETWEEN 1 AND 99),
  CONSTRAINT sla_policy_escalation_ck CHECK (escalation IS NULL OR jsonb_typeof(escalation) = 'array')
);

ALTER TABLE app.sla_policy ENABLE ROW LEVEL SECURITY;
CREATE POLICY sla_policy_tenant_isolation ON app.sla_policy AS RESTRICTIVE FOR ALL TO app_rw, app_worker, app_ro
  USING (tenant_id = (SELECT app.ctx_tenant())) WITH CHECK (tenant_id = (SELECT app.ctx_tenant()));
CREATE POLICY sla_policy_read ON app.sla_policy FOR SELECT TO app_rw, app_worker, app_ro USING (true);
CREATE POLICY sla_policy_admin ON app.sla_policy FOR ALL TO app_rw
  USING ((SELECT app.studio_has_role('admin', NULL, NULL))) WITH CHECK ((SELECT app.studio_has_role('admin', NULL, NULL)));
GRANT SELECT ON app.sla_policy TO app_rw, app_worker, app_ro;
GRANT INSERT, UPDATE ON app.sla_policy TO app_rw;

-- Down Migration
DROP TABLE IF EXISTS app.sla_policy;
