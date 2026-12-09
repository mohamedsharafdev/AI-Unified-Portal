-- Up Migration
-- Masar identity (9 Dec 2026): navy frame, Masar blue for actions, gold for highlights.
-- Masar blue becomes the default accent; tenants on the previous default (emerald) move to it.
ALTER TABLE app.tenant_settings
  DROP CONSTRAINT tenant_settings_accent_ck,
  ADD CONSTRAINT tenant_settings_accent_ck CHECK (accent IN ('masar', 'emerald', 'teal', 'blue', 'green', 'plum', 'indigo', 'slate')),
  ALTER COLUMN accent SET DEFAULT 'masar';
UPDATE app.tenant_settings SET accent = 'masar' WHERE accent = 'emerald';

CREATE OR REPLACE FUNCTION app.public_branding(p_slug text)
RETURNS TABLE (portal_name text, portal_name_ar text, accent text, logo_version text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT s.portal_name, s.portal_name_ar, coalesce(s.accent, 'masar'),
         CASE WHEN l.tenant_id IS NULL THEN NULL ELSE to_char(l.updated_at AT TIME ZONE 'UTC', 'YYYYMMDDHH24MISSUS') END
    FROM app.tenant t
    LEFT JOIN app.tenant_settings s ON s.tenant_id = t.id
    LEFT JOIN app.tenant_logo l ON l.tenant_id = t.id
   WHERE t.slug = p_slug AND t.status = 'active';
$$;

-- Down Migration
UPDATE app.tenant_settings SET accent = 'emerald' WHERE accent = 'masar';
ALTER TABLE app.tenant_settings
  DROP CONSTRAINT tenant_settings_accent_ck,
  ADD CONSTRAINT tenant_settings_accent_ck CHECK (accent IN ('emerald', 'teal', 'blue', 'green', 'plum', 'indigo', 'slate')),
  ALTER COLUMN accent SET DEFAULT 'emerald';
CREATE OR REPLACE FUNCTION app.public_branding(p_slug text)
RETURNS TABLE (portal_name text, portal_name_ar text, accent text, logo_version text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT s.portal_name, s.portal_name_ar, coalesce(s.accent, 'emerald'),
         CASE WHEN l.tenant_id IS NULL THEN NULL ELSE to_char(l.updated_at AT TIME ZONE 'UTC', 'YYYYMMDDHH24MISSUS') END
    FROM app.tenant t
    LEFT JOIN app.tenant_settings s ON s.tenant_id = t.id
    LEFT JOIN app.tenant_logo l ON l.tenant_id = t.id
   WHERE t.slug = p_slug AND t.status = 'active';
$$;
