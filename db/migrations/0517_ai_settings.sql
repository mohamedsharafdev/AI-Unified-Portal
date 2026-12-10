-- Up Migration
-- AI assistant settings per tenant: which provider reads documents and answers
-- search questions. Keys never live here: the server reads them from its own
-- environment (ANTHROPIC_API_KEY, AZURE_OPENAI_*), set by the customer's IT.

SET LOCAL lock_timeout = '5s';

CREATE TABLE app.ai_settings (
  tenant_id   uuid        NOT NULL,
  provider    text        NOT NULL DEFAULT 'off',
  version     integer     NOT NULL DEFAULT 1,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  -- NULL until someone changes the setting.
  updated_by  uuid,
  CONSTRAINT ai_settings_pkey PRIMARY KEY (tenant_id),
  CONSTRAINT ai_settings_provider_ck CHECK (provider IN ('off', 'anthropic', 'azure_openai')),
  CONSTRAINT ai_settings_tenant_fk FOREIGN KEY (tenant_id) REFERENCES app.tenant (id) ON DELETE CASCADE
);

ALTER TABLE app.ai_settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY ai_settings_tenant_isolation ON app.ai_settings AS RESTRICTIVE FOR ALL TO app_rw, app_worker, app_ro
  USING (tenant_id = (SELECT app.ctx_tenant())) WITH CHECK (tenant_id = (SELECT app.ctx_tenant()));
-- Everyone in the tenant may know whether AI is on; tenant-wide Studio admins change it.
CREATE POLICY ai_settings_read ON app.ai_settings FOR SELECT TO app_rw, app_ro, app_worker USING (true);
CREATE POLICY ai_settings_admin ON app.ai_settings FOR ALL TO app_rw
  USING ((SELECT app.ctx_is_people_admin())) WITH CHECK ((SELECT app.ctx_is_people_admin()));
GRANT SELECT ON app.ai_settings TO app_rw, app_ro, app_worker;
GRANT INSERT, UPDATE ON app.ai_settings TO app_rw;

-- Down Migration
DROP TABLE IF EXISTS app.ai_settings;
