-- Up Migration
-- Memo templates (Studio > Memo templates): Word files with the organisation's letterheads.
-- A memo starts from the one its author picks among those open to their department, else the
-- default, else the plain starter page. The printed details ({{from}}, {{to}}, {{date}},
-- {{reference}}, {{subject}}) and the body are added on the letterhead's page.
CREATE TABLE app.cts_memo_template (
  tenant_id   uuid        NOT NULL,
  id          uuid        NOT NULL DEFAULT app.uuid_v7(),
  name        text        NOT NULL,
  name_ar     text,
  file_name   text        NOT NULL,
  data        bytea       NOT NULL,
  is_default  boolean     NOT NULL DEFAULT false,
  -- Departments that may use it (their sub-departments too); empty: everyone.
  unit_ids    uuid[]      NOT NULL DEFAULT '{}',
  active      boolean     NOT NULL DEFAULT true,
  updated_by  uuid        NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cts_memo_template_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT cts_memo_template_tenant_fk FOREIGN KEY (tenant_id) REFERENCES app.tenant (id) ON DELETE CASCADE,
  CONSTRAINT cts_memo_template_size_ck CHECK (octet_length(data) BETWEEN 1 AND 20971520),
  CONSTRAINT cts_memo_template_name_ck CHECK (length(btrim(name)) BETWEEN 1 AND 120 AND (name_ar IS NULL OR length(name_ar) <= 120)),
  CONSTRAINT cts_memo_template_file_ck CHECK (length(file_name) BETWEEN 1 AND 200),
  CONSTRAINT cts_memo_template_default_ck CHECK (NOT is_default OR active)
);
-- At most one default per tenant.
CREATE UNIQUE INDEX cts_memo_template_default_ux ON app.cts_memo_template (tenant_id) WHERE is_default;

ALTER TABLE app.cts_memo_template ENABLE ROW LEVEL SECURITY;
CREATE POLICY cts_memo_template_tenant_isolation ON app.cts_memo_template AS RESTRICTIVE FOR ALL TO app_rw, app_worker, app_ro
  USING (tenant_id = (SELECT app.ctx_tenant())) WITH CHECK (tenant_id = (SELECT app.ctx_tenant()));
-- Everyone in the tenant starts memos from them; tenant-wide Studio admins manage them.
CREATE POLICY cts_memo_template_read ON app.cts_memo_template FOR SELECT TO app_rw, app_ro, app_worker USING (true);
CREATE POLICY cts_memo_template_admin ON app.cts_memo_template FOR ALL TO app_rw
  USING ((SELECT app.ctx_is_people_admin())) WITH CHECK ((SELECT app.ctx_is_people_admin()));
GRANT SELECT ON app.cts_memo_template TO app_rw, app_ro, app_worker;
GRANT INSERT, UPDATE, DELETE ON app.cts_memo_template TO app_rw;

-- The template a memo was started from (kept if the template is removed later: the file is the memo's own).
ALTER TABLE app.cts_correspondence ADD COLUMN memo_template_id uuid;

-- Down Migration
ALTER TABLE app.cts_correspondence DROP COLUMN memo_template_id;
DROP TABLE app.cts_memo_template;
