-- Up Migration
-- Tenant settings, edited in the Studio by tenant-wide Studio admins:
--   tenant_settings  portal name (EN/AR), brand colour (one of the design system's
--                    validated accents), custom domain and its DNS verification
--   tenant_logo      the organisation's logo (PNG, JPEG or WebP, at most 256 KB);
--                    kept apart so the audited settings row stays small
-- The working week, time zone and holidays stay in the SLA area's default business
-- calendar; Studio admins may now change calendars and holidays too.

SET LOCAL lock_timeout = '5s';

CREATE TABLE app.tenant_settings (
  tenant_id           uuid        NOT NULL,
  -- NULL: the product name ("Services Portal").
  portal_name         text,
  portal_name_ar      text,
  accent              text        NOT NULL DEFAULT 'teal',
  -- NULL until a logo is uploaded; changes with each upload (cache busting, audit).
  logo_updated_at     timestamptz,
  -- Lower-case host name, e.g. portal.example.com. NULL: only <slug>.<platform domain>.
  custom_domain       text,
  -- The TXT value expected at _portal-verify.<custom_domain>. Set with the domain.
  domain_token        text,
  -- NULL until the TXT record was found; cleared when the domain changes.
  domain_verified_at  timestamptz,
  version             integer     NOT NULL DEFAULT 1,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  updated_by          uuid,
  CONSTRAINT tenant_settings_pkey PRIMARY KEY (tenant_id),
  CONSTRAINT tenant_settings_tenant_fk FOREIGN KEY (tenant_id) REFERENCES app.tenant (id) ON DELETE CASCADE,
  CONSTRAINT tenant_settings_name_ck CHECK (portal_name IS NULL OR length(btrim(portal_name)) BETWEEN 1 AND 80),
  CONSTRAINT tenant_settings_name_ar_ck CHECK (portal_name_ar IS NULL OR length(btrim(portal_name_ar)) BETWEEN 1 AND 80),
  CONSTRAINT tenant_settings_accent_ck CHECK (accent IN ('teal', 'blue', 'green', 'plum', 'indigo', 'slate')),
  CONSTRAINT tenant_settings_domain_ck CHECK (custom_domain IS NULL OR (
    custom_domain ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$' AND length(custom_domain) <= 253)),
  CONSTRAINT tenant_settings_domain_token_ck CHECK ((custom_domain IS NULL) = (domain_token IS NULL)),
  CONSTRAINT tenant_settings_verified_ck CHECK (domain_verified_at IS NULL OR custom_domain IS NOT NULL)
);
-- A host name belongs to one tenant at most.
CREATE UNIQUE INDEX tenant_settings_domain_uk ON app.tenant_settings (custom_domain) WHERE custom_domain IS NOT NULL;
CREATE TRIGGER tenant_settings_timestamps BEFORE INSERT OR UPDATE ON app.tenant_settings FOR EACH ROW EXECUTE FUNCTION app.tg_timestamps();
CREATE TRIGGER tenant_settings_version BEFORE UPDATE ON app.tenant_settings FOR EACH ROW EXECUTE FUNCTION app.tg_version();
CREATE TRIGGER tenant_settings_audit AFTER INSERT OR UPDATE OR DELETE ON app.tenant_settings
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit('tenant_id');

CREATE TABLE app.tenant_logo (
  tenant_id     uuid        NOT NULL,
  content_type  text        NOT NULL,
  data          bytea       NOT NULL,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tenant_logo_pkey PRIMARY KEY (tenant_id),
  CONSTRAINT tenant_logo_tenant_fk FOREIGN KEY (tenant_id) REFERENCES app.tenant (id) ON DELETE CASCADE,
  CONSTRAINT tenant_logo_type_ck CHECK (content_type IN ('image/png', 'image/jpeg', 'image/webp')),
  CONSTRAINT tenant_logo_size_ck CHECK (octet_length(data) BETWEEN 1 AND 262144)
);

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['tenant_settings', 'tenant_logo'] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY %I ON app.%I AS RESTRICTIVE FOR ALL TO app_rw, app_worker, app_ro
                     USING (tenant_id = (SELECT app.ctx_tenant())) WITH CHECK (tenant_id = (SELECT app.ctx_tenant()))$p$,
                   t || '_tenant_isolation', t);
    -- Everyone in the tenant sees the branding; tenant-wide Studio admins change it.
    EXECUTE format('CREATE POLICY %I ON app.%I FOR SELECT TO app_rw, app_ro USING (true)', t || '_read', t);
    EXECUTE format($p$CREATE POLICY %I ON app.%I FOR ALL TO app_rw
                     USING ((SELECT app.ctx_is_people_admin())) WITH CHECK ((SELECT app.ctx_is_people_admin()))$p$, t || '_admin', t);
    EXECUTE format('CREATE POLICY %I ON app.%I FOR SELECT TO app_worker USING (true)', t || '_worker_read', t);
    EXECUTE format('GRANT SELECT ON app.%I TO app_rw, app_ro, app_worker', t);
    EXECUTE format('GRANT INSERT, UPDATE, DELETE ON app.%I TO app_rw', t);
  END LOOP;
END
$$;

-- Studio admins also keep the working week and holidays (the SLA admin role still can).
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['business_calendar', 'calendar_holiday'] LOOP
    EXECUTE format($p$CREATE POLICY %I ON app.%I FOR ALL TO app_rw
                     USING ((SELECT app.ctx_is_people_admin())) WITH CHECK ((SELECT app.ctx_is_people_admin()))$p$, t || '_studio_admin', t);
  END LOOP;
END
$$;

-- Before sign-in: the branding of an active tenant (no logo bytes), by slug.
CREATE OR REPLACE FUNCTION app.public_branding(p_slug text)
RETURNS TABLE (portal_name text, portal_name_ar text, accent text, logo_version text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT s.portal_name, s.portal_name_ar, coalesce(s.accent, 'teal'),
         CASE WHEN l.tenant_id IS NULL THEN NULL ELSE to_char(l.updated_at AT TIME ZONE 'UTC', 'YYYYMMDDHH24MISSUS') END
    FROM app.tenant t
    LEFT JOIN app.tenant_settings s ON s.tenant_id = t.id
    LEFT JOIN app.tenant_logo l ON l.tenant_id = t.id
   WHERE t.slug = p_slug AND t.status = 'active';
$$;
-- The logo image of an active tenant, by slug.
CREATE OR REPLACE FUNCTION app.public_logo(p_slug text)
RETURNS TABLE (content_type text, data bytea, updated_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT l.content_type, l.data, l.updated_at
    FROM app.tenant t JOIN app.tenant_logo l ON l.tenant_id = t.id
   WHERE t.slug = p_slug AND t.status = 'active';
$$;
-- A verified custom domain's tenant slug (the portal on portal.example.com finds its tenant).
CREATE OR REPLACE FUNCTION app.tenant_slug_for_domain(p_host text)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT t.slug FROM app.tenant_settings s JOIN app.tenant t ON t.id = s.tenant_id
   WHERE s.custom_domain = lower(p_host) AND s.domain_verified_at IS NOT NULL AND t.status = 'active';
$$;
-- Whether another tenant already uses a host name (the unique index is not visible through RLS).
CREATE OR REPLACE FUNCTION app.domain_taken(p_host text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT EXISTS (SELECT 1 FROM app.tenant_settings WHERE custom_domain = lower(p_host) AND tenant_id <> app.ctx_tenant());
$$;
REVOKE ALL ON FUNCTION app.public_branding(text), app.public_logo(text), app.tenant_slug_for_domain(text), app.domain_taken(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.public_branding(text), app.public_logo(text), app.tenant_slug_for_domain(text), app.domain_taken(text) TO app_rw;

-- Down Migration
DROP FUNCTION IF EXISTS app.domain_taken(text);
DROP FUNCTION IF EXISTS app.tenant_slug_for_domain(text);
DROP FUNCTION IF EXISTS app.public_logo(text);
DROP FUNCTION IF EXISTS app.public_branding(text);
DROP POLICY IF EXISTS calendar_holiday_studio_admin ON app.calendar_holiday;
DROP POLICY IF EXISTS business_calendar_studio_admin ON app.business_calendar;
DROP TABLE IF EXISTS app.tenant_logo;
DROP TABLE IF EXISTS app.tenant_settings;
