-- Up Migration
-- SSO configuration per tenant and the membership cache that feeds the RLS
-- context (company scope, groups, roles). Filled by SCIM / group sync; read once
-- per request (and cached briefly) to build SET LOCAL app.* values.

SET LOCAL lock_timeout = '5s';

-- One row per trusted identity provider issuer. Several tenants can never share
-- an issuer: the issuer decides the tenant before any user data is read.
CREATE TABLE app.tenant_idp (
  id               uuid        NOT NULL DEFAULT app.uuid_v7(),
  tenant_id        uuid        NOT NULL,
  protocol         text        NOT NULL DEFAULT 'oidc',
  issuer           text        NOT NULL,
  audience         text        NOT NULL,
  jwks_uri         text        NOT NULL,
  -- Claim that carries the stable user id (Entra ID: oid).
  subject_claim    text        NOT NULL DEFAULT 'oid',
  active           boolean     NOT NULL DEFAULT true,
  version          integer     NOT NULL DEFAULT 1,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tenant_idp_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT tenant_idp_issuer_uk UNIQUE (issuer),
  CONSTRAINT tenant_idp_protocol_ck CHECK (protocol IN ('oidc', 'saml')),
  CONSTRAINT tenant_idp_issuer_ck CHECK (issuer ~ '^https://'),
  CONSTRAINT tenant_idp_jwks_ck CHECK (jwks_uri ~ '^https://'),
  CONSTRAINT tenant_idp_claim_ck CHECK (subject_claim ~ '^[a-z_]{2,40}$'),
  CONSTRAINT tenant_idp_tenant_fk FOREIGN KEY (tenant_id) REFERENCES app.tenant (id) ON DELETE RESTRICT
);

CREATE TABLE app.app_user_company (
  tenant_id   uuid        NOT NULL,
  user_id     uuid        NOT NULL,
  company_id  uuid        NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT app_user_company_pkey PRIMARY KEY (tenant_id, user_id, company_id),
  CONSTRAINT app_user_company_user_fk FOREIGN KEY (tenant_id, user_id) REFERENCES app.app_user (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT app_user_company_company_fk FOREIGN KEY (tenant_id, company_id) REFERENCES app.company (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX app_user_company_company_idx ON app.app_user_company (tenant_id, company_id);

CREATE TABLE app.app_group_member (
  tenant_id   uuid        NOT NULL,
  group_id    uuid        NOT NULL,
  user_id     uuid        NOT NULL,
  -- Last time group sync confirmed this membership; drives the revocation-lag metric.
  synced_at   timestamptz NOT NULL DEFAULT now(),
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT app_group_member_pkey PRIMARY KEY (tenant_id, group_id, user_id),
  CONSTRAINT app_group_member_group_fk FOREIGN KEY (tenant_id, group_id) REFERENCES app.app_group (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT app_group_member_user_fk FOREIGN KEY (tenant_id, user_id) REFERENCES app.app_user (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX app_group_member_user_idx ON app.app_group_member (tenant_id, user_id);

-- Run-time roles (design-time Studio roles are separate, Phase 3). A role is
-- granted to a user directly or to a group.
CREATE TABLE app.app_role_grant (
  id          uuid        NOT NULL DEFAULT app.uuid_v7(),
  tenant_id   uuid        NOT NULL,
  role        text        NOT NULL,
  -- Exactly one of user_id / group_id is set (see CHECK).
  user_id     uuid,
  group_id    uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT app_role_grant_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT app_role_grant_role_ck CHECK (role ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$'),
  CONSTRAINT app_role_grant_target_ck CHECK ((user_id IS NULL) <> (group_id IS NULL)),
  CONSTRAINT app_role_grant_user_uk UNIQUE (tenant_id, role, user_id),
  CONSTRAINT app_role_grant_group_uk UNIQUE (tenant_id, role, group_id),
  CONSTRAINT app_role_grant_user_fk FOREIGN KEY (tenant_id, user_id) REFERENCES app.app_user (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT app_role_grant_group_fk FOREIGN KEY (tenant_id, group_id) REFERENCES app.app_group (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX app_role_grant_user_idx ON app.app_role_grant (tenant_id, user_id) WHERE user_id IS NOT NULL;
CREATE INDEX app_role_grant_group_idx ON app.app_role_grant (tenant_id, group_id) WHERE group_id IS NOT NULL;

CREATE TRIGGER tenant_idp_timestamps BEFORE INSERT OR UPDATE ON app.tenant_idp
  FOR EACH ROW EXECUTE FUNCTION app.tg_timestamps();
CREATE TRIGGER tenant_idp_version BEFORE UPDATE ON app.tenant_idp
  FOR EACH ROW EXECUTE FUNCTION app.tg_version();
CREATE TRIGGER tenant_idp_audit AFTER INSERT OR UPDATE OR DELETE ON app.tenant_idp
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit('tenant_id', 'id');
CREATE TRIGGER app_user_company_audit AFTER INSERT OR UPDATE OR DELETE ON app.app_user_company
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit('tenant_id', 'user_id', 'company_id');
CREATE TRIGGER app_group_member_audit AFTER INSERT OR DELETE ON app.app_group_member
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit('tenant_id', 'group_id', 'user_id');
CREATE TRIGGER app_role_grant_audit AFTER INSERT OR UPDATE OR DELETE ON app.app_role_grant
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit('tenant_id', 'id');

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['tenant_idp', 'app_user_company', 'app_group_member', 'app_role_grant'] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY %I ON app.%I AS RESTRICTIVE FOR ALL TO app_rw, app_worker, app_ro
                     USING (tenant_id = (SELECT app.ctx_tenant()))
                     WITH CHECK (tenant_id = (SELECT app.ctx_tenant()))$p$, t || '_tenant_isolation', t);
    EXECUTE format('CREATE POLICY %I ON app.%I FOR SELECT TO app_rw, app_worker, app_ro USING (true)', t || '_read', t);
    EXECUTE format('CREATE POLICY %I ON app.%I FOR ALL TO app_worker USING (true) WITH CHECK (true)', t || '_provision', t);
    EXECUTE format('GRANT SELECT ON app.%I TO app_rw, app_ro', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON app.%I TO app_worker', t);
  END LOOP;
END
$$;

-- Issuer -> tenant lookup, needed before any tenant context exists.
-- Returns nothing for unknown or inactive issuers and suspended tenants.
CREATE OR REPLACE FUNCTION app.resolve_idp(p_issuer text)
RETURNS TABLE (tenant_id uuid, audience text, jwks_uri text, subject_claim text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT i.tenant_id, i.audience, i.jwks_uri, i.subject_claim
    FROM app.tenant_idp i
    JOIN app.tenant t ON t.id = i.tenant_id
   WHERE i.issuer = p_issuer AND i.active AND t.status = 'active';
$$;

-- Builds the RLS context for an authenticated subject in one round trip.
CREATE OR REPLACE FUNCTION app.resolve_principal(p_tenant_id uuid, p_external_id text)
RETURNS TABLE (user_id uuid, company_ids uuid[], group_ids uuid[], roles text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT u.id,
         coalesce((SELECT array_agg(uc.company_id ORDER BY uc.company_id)
                     FROM app.app_user_company uc JOIN app.company c ON c.tenant_id = uc.tenant_id AND c.id = uc.company_id
                    WHERE uc.tenant_id = u.tenant_id AND uc.user_id = u.id AND c.active), '{}'),
         coalesce((SELECT array_agg(m.group_id ORDER BY m.group_id)
                     FROM app.app_group_member m JOIN app.app_group g ON g.tenant_id = m.tenant_id AND g.id = m.group_id
                    WHERE m.tenant_id = u.tenant_id AND m.user_id = u.id AND g.active), '{}'),
         coalesce((SELECT array_agg(DISTINCT r.role ORDER BY r.role)
                     FROM app.app_role_grant r
                    WHERE r.tenant_id = u.tenant_id
                      AND (r.user_id = u.id
                           OR r.group_id IN (SELECT m.group_id FROM app.app_group_member m
                                              WHERE m.tenant_id = u.tenant_id AND m.user_id = u.id))), '{}')
    FROM app.app_user u
   WHERE u.tenant_id = p_tenant_id AND u.external_id = p_external_id AND u.active AND NOT u.is_system;
$$;

GRANT EXECUTE ON FUNCTION app.resolve_idp(text), app.resolve_principal(uuid, text) TO app_rw;

-- Down Migration
DROP FUNCTION IF EXISTS app.resolve_principal(uuid, text);
DROP FUNCTION IF EXISTS app.resolve_idp(text);
DROP TABLE IF EXISTS app.app_role_grant;
DROP TABLE IF EXISTS app.app_group_member;
DROP TABLE IF EXISTS app.app_user_company;
DROP TABLE IF EXISTS app.tenant_idp;
