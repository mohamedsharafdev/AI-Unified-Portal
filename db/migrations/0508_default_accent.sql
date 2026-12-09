-- Up Migration
-- Design refresh (9 Dec 2026): the portal's default brand colour is Union blue ("blue").
-- A tenant that chose another accent keeps it; only the default (no choice made) changes.
ALTER TABLE app.tenant_settings ALTER COLUMN accent SET DEFAULT 'blue';

CREATE OR REPLACE FUNCTION app.public_branding(p_slug text)
RETURNS TABLE (portal_name text, portal_name_ar text, accent text, logo_version text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT s.portal_name, s.portal_name_ar, coalesce(s.accent, 'blue'),
         CASE WHEN l.tenant_id IS NULL THEN NULL ELSE to_char(l.updated_at AT TIME ZONE 'UTC', 'YYYYMMDDHH24MISSUS') END
    FROM app.tenant t
    LEFT JOIN app.tenant_settings s ON s.tenant_id = t.id
    LEFT JOIN app.tenant_logo l ON l.tenant_id = t.id
   WHERE t.slug = p_slug AND t.status = 'active';
$$;

-- Down Migration
ALTER TABLE app.tenant_settings ALTER COLUMN accent SET DEFAULT 'teal';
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
