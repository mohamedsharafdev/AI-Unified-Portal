-- Up Migration
-- "Scan to fill" per service: the requester uploads or photographs a document and the
-- tenant's AI fills the form. auto_send sends the request straight away when every
-- field was read with high confidence; otherwise the requester reviews and confirms.

SET LOCAL lock_timeout = '5s';

CREATE TABLE app.service_scan_settings (
  tenant_id     uuid        NOT NULL,
  service_code  text        NOT NULL,
  enabled       boolean     NOT NULL DEFAULT false,
  auto_send     boolean     NOT NULL DEFAULT false,
  version       integer     NOT NULL DEFAULT 1,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  updated_by    uuid,
  CONSTRAINT service_scan_settings_pkey PRIMARY KEY (tenant_id, service_code),
  CONSTRAINT service_scan_settings_code_ck CHECK (length(service_code) BETWEEN 1 AND 100),
  CONSTRAINT service_scan_settings_tenant_fk FOREIGN KEY (tenant_id) REFERENCES app.tenant (id) ON DELETE CASCADE
);

ALTER TABLE app.service_scan_settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY service_scan_settings_tenant_isolation ON app.service_scan_settings AS RESTRICTIVE FOR ALL TO app_rw, app_worker, app_ro
  USING (tenant_id = (SELECT app.ctx_tenant())) WITH CHECK (tenant_id = (SELECT app.ctx_tenant()));
CREATE POLICY service_scan_settings_read ON app.service_scan_settings FOR SELECT TO app_rw, app_ro, app_worker USING (true);
CREATE POLICY service_scan_settings_admin ON app.service_scan_settings FOR ALL TO app_rw
  USING ((SELECT app.ctx_is_people_admin())) WITH CHECK ((SELECT app.ctx_is_people_admin()));
GRANT SELECT ON app.service_scan_settings TO app_rw, app_ro, app_worker;
GRANT INSERT, UPDATE ON app.service_scan_settings TO app_rw;

-- Down Migration
DROP TABLE IF EXISTS app.service_scan_settings;
