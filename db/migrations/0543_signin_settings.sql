-- Up Migration
-- Sign-in settings in the Studio (plan P6a): the tenant's identity provider (issuer, client id,
-- audience, scope, directory) is read and changed by tenant-wide Studio admins through these two
-- functions; tenant_idp itself stays with the platform's authentication code.
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION app.signin_settings(p_tenant uuid)
RETURNS TABLE (id uuid, protocol text, issuer text, audience text, jwks_uri text, subject_claim text, portal_client_id text,
               portal_scope text, jit_provisioning boolean, directory_url text, active boolean, version integer, updated_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT i.id, i.protocol, i.issuer, i.audience, i.jwks_uri, i.subject_claim, i.portal_client_id, i.portal_scope,
         i.jit_provisioning, i.directory_url, i.active, i.version, i.updated_at
    FROM app.tenant_idp i
   WHERE i.tenant_id = p_tenant AND p_tenant = app.ctx_tenant() AND app.ctx_is_people_admin()
   ORDER BY i.created_at, i.id LIMIT 1;
$$;
REVOKE ALL ON FUNCTION app.signin_settings(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.signin_settings(uuid) TO app_rw;

-- Changes the portal sign-in of the caller's tenant. The caller has checked the issuer answers
-- (discovery and keys) just before; the version guards against two admins saving at once.
CREATE FUNCTION app.signin_save(p_tenant uuid, p_id uuid, p_version integer, p_issuer text, p_audience text, p_jwks_uri text,
                                p_client_id text, p_scope text, p_subject_claim text, p_directory_url text)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  v integer;
BEGIN
  IF p_tenant IS DISTINCT FROM app.ctx_tenant() OR NOT app.ctx_is_people_admin() THEN
    RAISE EXCEPTION 'only tenant-wide Studio admins change sign-in' USING ERRCODE = '42501';
  END IF;
  UPDATE app.tenant_idp SET issuer = p_issuer, audience = p_audience, jwks_uri = p_jwks_uri,
         portal_client_id = p_client_id, portal_scope = p_scope, subject_claim = p_subject_claim,
         directory_url = p_directory_url, version = version + 1, updated_at = now()
   WHERE tenant_id = p_tenant AND id = p_id AND version = p_version
  RETURNING version INTO v;
  IF v IS NULL THEN
    RAISE EXCEPTION 'sign-in settings changed meanwhile' USING ERRCODE = '40001';
  END IF;
  RETURN v;
END
$$;
REVOKE ALL ON FUNCTION app.signin_save(uuid, uuid, integer, text, text, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.signin_save(uuid, uuid, integer, text, text, text, text, text, text, text) TO app_rw;

-- Down Migration
DROP FUNCTION IF EXISTS app.signin_save(uuid, uuid, integer, text, text, text, text, text, text, text);
DROP FUNCTION IF EXISTS app.signin_settings(uuid);
