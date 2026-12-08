-- Up Migration
-- Phase 2 (portal shell): self-service preferences. Users cannot update
-- app_user directly (it is provisioned by the identity sync); this function
-- lets the signed-in user change only their own preferences.

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION app.set_my_preferences(p_locale text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
BEGIN
  IF app.ctx_tenant() IS NULL OR app.ctx_user() IS NULL THEN
    RAISE EXCEPTION 'no signed-in user' USING ERRCODE = '42501';
  END IF;
  UPDATE app.app_user SET locale = p_locale
   WHERE tenant_id = app.ctx_tenant() AND id = app.ctx_user();
END
$$;
REVOKE EXECUTE ON FUNCTION app.set_my_preferences(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_my_preferences(text) TO app_rw;

-- Directory lookup for reassign and delegation pickers (name or email, any position).
CREATE INDEX app_user_directory_trgm_idx ON app.app_user USING gin ((display_name || ' ' || email) gin_trgm_ops) WHERE active;

-- Down Migration
DROP INDEX IF EXISTS app.app_user_directory_trgm_idx;
DROP FUNCTION IF EXISTS app.set_my_preferences(text);
