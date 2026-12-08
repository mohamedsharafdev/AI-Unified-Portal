-- Up Migration
-- Portal sign-in (Phase 2, decisions 1 and 2 approved on 2026-12-08).
--
-- 1. tenant_idp gains what the browser needs to start an OIDC sign-in with the
--    tenant's own IdP: the portal's client id and the API scope to request.
--    The authority is the issuer, which is already stored.
-- 2. Users are created at their first sign-in from the verified token, and
--    memberships of IdP-synced groups follow the token's groups claim.
--    Trade-off: leavers are only deactivated by SCIM or an administrator
--    (a token is never issued to them, so they cannot sign in meanwhile), and
--    group changes apply at the next sign-in or principal-cache refresh.

ALTER TABLE app.tenant_idp
  -- NULL when this IdP is used only for API clients, not for the portal.
  ADD COLUMN portal_client_id text,
  -- NULL together with portal_client_id. Entra ID: api://<api-app-id>/access_as_user.
  ADD COLUMN portal_scope text,
  ADD COLUMN jit_provisioning boolean NOT NULL DEFAULT true,
  -- NULL: users created at first sign-in get no company until an administrator assigns one.
  ADD COLUMN jit_company_id uuid,
  ADD CONSTRAINT tenant_idp_portal_pair_ck CHECK ((portal_client_id IS NULL) = (portal_scope IS NULL)),
  ADD CONSTRAINT tenant_idp_portal_client_ck CHECK (portal_client_id IS NULL OR (length(portal_client_id) BETWEEN 3 AND 200 AND portal_client_id ~ '^[A-Za-z0-9._:-]+$')),
  ADD CONSTRAINT tenant_idp_portal_scope_ck CHECK (portal_scope IS NULL OR (length(portal_scope) BETWEEN 3 AND 500 AND portal_scope ~ '^[A-Za-z0-9._:/ -]+$')),
  ADD CONSTRAINT tenant_idp_jit_company_fk FOREIGN KEY (tenant_id, jit_company_id) REFERENCES app.company (tenant_id, id) ON DELETE RESTRICT;

-- Public: what the portal's sign-in page needs for a tenant slug. Returns no
-- row for unknown or suspended tenants and tenants without a portal client, so
-- the endpoint reveals nothing beyond "sign-in is configured".
CREATE OR REPLACE FUNCTION app.public_login_config(p_slug text)
RETURNS TABLE (tenant_name text, authority text, client_id text, scope text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT t.name, i.issuer, i.portal_client_id, i.portal_scope
    FROM app.tenant t
    JOIN app.tenant_idp i ON i.tenant_id = t.id
   WHERE t.slug = p_slug AND t.status = 'active' AND i.active AND i.protocol = 'oidc' AND i.portal_client_id IS NOT NULL
   ORDER BY i.created_at, i.id
   LIMIT 1;
$$;

-- Creates or refreshes the user behind a verified token, syncs IdP group
-- memberships, and returns the principal (same shape as resolve_principal).
-- Called only after the token's signature, issuer and audience were verified;
-- p_issuer selects the IdP row so its JIT settings apply.
--   p_email / p_display_name: NULL keeps the stored value (needed to create a user).
--   p_group_ids: NULL when the token carries no groups claim (not configured, or
--   Entra "overage" with too many groups): memberships are then left unchanged.
-- An existing user who was deactivated stays out; is_system users never sign in.
CREATE OR REPLACE FUNCTION app.provision_principal(
  p_issuer text, p_external_id text, p_email text, p_display_name text, p_group_ids text[])
RETURNS TABLE (user_id uuid, company_ids uuid[], group_ids uuid[], roles text[])
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
#variable_conflict use_column
DECLARE
  v_idp   app.tenant_idp%ROWTYPE;
  v_user  app.app_user%ROWTYPE;
  v_email text := lower(nullif(btrim(p_email), ''));
  v_name  text := left(nullif(btrim(p_display_name), ''), 200);
BEGIN
  SELECT i.* INTO v_idp FROM app.tenant_idp i JOIN app.tenant t ON t.id = i.tenant_id
   WHERE i.issuer = p_issuer AND i.active AND t.status = 'active';
  IF NOT FOUND THEN RETURN; END IF;
  IF v_email IS NOT NULL AND v_email NOT LIKE '%_@_%' THEN v_email := NULL; END IF;

  SELECT * INTO v_user FROM app.app_user u WHERE u.tenant_id = v_idp.tenant_id AND u.external_id = p_external_id;
  IF NOT FOUND THEN
    IF NOT v_idp.jit_provisioning OR v_email IS NULL THEN RETURN; END IF;
    INSERT INTO app.app_user (tenant_id, external_id, email, display_name)
    VALUES (v_idp.tenant_id, p_external_id, v_email, coalesce(v_name, v_email))
    ON CONFLICT (tenant_id, external_id) DO NOTHING
    RETURNING * INTO v_user;
    IF NOT FOUND THEN
      -- A concurrent first request created the user.
      SELECT * INTO v_user FROM app.app_user u WHERE u.tenant_id = v_idp.tenant_id AND u.external_id = p_external_id;
    ELSIF v_idp.jit_company_id IS NOT NULL THEN
      INSERT INTO app.app_user_company (tenant_id, user_id, company_id) VALUES (v_idp.tenant_id, v_user.id, v_idp.jit_company_id)
      ON CONFLICT DO NOTHING;
    END IF;
  ELSIF v_user.active AND NOT v_user.is_system
        AND (coalesce(v_email, v_user.email) <> v_user.email OR coalesce(v_name, v_user.display_name) <> v_user.display_name) THEN
    UPDATE app.app_user SET email = coalesce(v_email, email), display_name = coalesce(v_name, display_name)
     WHERE tenant_id = v_user.tenant_id AND id = v_user.id;
  END IF;
  IF NOT v_user.active OR v_user.is_system THEN RETURN; END IF;

  IF p_group_ids IS NOT NULL THEN
    -- Only groups that come from the IdP (external_id set) are synced; platform groups are left alone.
    DELETE FROM app.app_group_member m
     USING app.app_group g
     WHERE m.tenant_id = v_user.tenant_id AND m.user_id = v_user.id
       AND g.tenant_id = m.tenant_id AND g.id = m.group_id AND g.external_id IS NOT NULL
       AND NOT (g.external_id = ANY (p_group_ids));
    INSERT INTO app.app_group_member (tenant_id, group_id, user_id)
    SELECT v_user.tenant_id, g.id, v_user.id FROM app.app_group g
     WHERE g.tenant_id = v_user.tenant_id AND g.external_id = ANY (p_group_ids)
    ON CONFLICT (tenant_id, group_id, user_id) DO UPDATE SET synced_at = now();
  END IF;

  RETURN QUERY SELECT * FROM app.resolve_principal(v_user.tenant_id, p_external_id);
END
$$;
REVOKE ALL ON FUNCTION app.public_login_config(text), app.provision_principal(text, text, text, text, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.public_login_config(text), app.provision_principal(text, text, text, text, text[]) TO app_rw;

-- Down Migration
DROP FUNCTION IF EXISTS app.provision_principal(text, text, text, text, text[]);
DROP FUNCTION IF EXISTS app.public_login_config(text);
ALTER TABLE app.tenant_idp
  DROP CONSTRAINT IF EXISTS tenant_idp_jit_company_fk,
  DROP CONSTRAINT IF EXISTS tenant_idp_portal_scope_ck,
  DROP CONSTRAINT IF EXISTS tenant_idp_portal_client_ck,
  DROP CONSTRAINT IF EXISTS tenant_idp_portal_pair_ck,
  DROP COLUMN IF EXISTS jit_company_id,
  DROP COLUMN IF EXISTS jit_provisioning,
  DROP COLUMN IF EXISTS portal_scope,
  DROP COLUMN IF EXISTS portal_client_id;
