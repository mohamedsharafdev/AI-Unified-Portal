-- Up Migration
-- CTS phase B: the memo's Word file. Greeting and body are written only in Word; every save is a
-- new version, and the file is locked while someone has it open in Word.
--
--   cts_file_version   every saved version of a letter's Word file (bytes kept here, immutable)
--   cts_edit_session   one "open in Word" session: a short-lived secret in the WebDAV address that
--                      Word uses (Word cannot send the portal's sign-in), which is also the lock.
--                      Only the SHA-256 of the secret is kept.
--
-- Word talks to /api/v1/cts/dav/<secret>/<file>.docx without a sign-in; the API finds the session
-- with app.cts_edit_session_lookup (the only way in without a tenant context) and then works in
-- that person's own RLS context, as if they had made the request.

SET LOCAL lock_timeout = '5s';

CREATE TABLE app.cts_file_version (
  id                 uuid        NOT NULL DEFAULT app.uuid_v7(),
  tenant_id          uuid        NOT NULL,
  correspondence_id  uuid        NOT NULL,
  version_no         integer     NOT NULL,
  -- template: first version from the Studio template; word: saved from Word; upload: the
  -- download-and-upload fallback; restore: an older version made current again.
  source             text        NOT NULL,
  file_name          text        NOT NULL,
  sha256             text        NOT NULL,
  size_bytes         integer     NOT NULL,
  data               bytea       NOT NULL,
  created_by         uuid        NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cts_file_version_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT cts_file_version_no_uk UNIQUE (tenant_id, correspondence_id, version_no),
  CONSTRAINT cts_file_version_no_ck CHECK (version_no > 0),
  CONSTRAINT cts_file_version_source_ck CHECK (source IN ('template', 'word', 'upload', 'restore')),
  CONSTRAINT cts_file_version_name_ck CHECK (length(btrim(file_name)) BETWEEN 1 AND 200),
  CONSTRAINT cts_file_version_sha_ck CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  -- 10 MB: a memo with a few pictures stays well below.
  CONSTRAINT cts_file_version_size_ck CHECK (size_bytes = octet_length(data) AND size_bytes BETWEEN 1 AND 10485760),
  CONSTRAINT cts_file_version_correspondence_fk FOREIGN KEY (tenant_id, correspondence_id)
    REFERENCES app.cts_correspondence (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT cts_file_version_created_by_fk FOREIGN KEY (tenant_id, created_by) REFERENCES app.app_user (tenant_id, id) ON DELETE RESTRICT
);
CREATE TRIGGER cts_file_version_immutable BEFORE UPDATE ON app.cts_file_version
  FOR EACH ROW EXECUTE FUNCTION app.tg_immutable_columns('id', 'tenant_id', 'correspondence_id', 'version_no', 'source', 'file_name', 'sha256', 'size_bytes', 'data', 'created_by', 'created_at');
-- The bytes are not audited (the row's facts are: who saved which version when).
CREATE TRIGGER cts_file_version_audit AFTER INSERT OR DELETE ON app.cts_file_version
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit('tenant_id', 'id');

CREATE TABLE app.cts_edit_session (
  id                 uuid        NOT NULL DEFAULT app.uuid_v7(),
  tenant_id          uuid        NOT NULL,
  correspondence_id  uuid        NOT NULL,
  user_id            uuid        NOT NULL,
  token_hash         bytea       NOT NULL,
  -- The editor's access when the session started (companies, groups, roles), so Word's requests
  -- run with the same RLS context as the person.
  context            jsonb       NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  expires_at         timestamptz NOT NULL,
  ended_at           timestamptz,
  CONSTRAINT cts_edit_session_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT cts_edit_session_token_uk UNIQUE (token_hash),
  CONSTRAINT cts_edit_session_hash_ck CHECK (octet_length(token_hash) = 32),
  CONSTRAINT cts_edit_session_context_ck CHECK (jsonb_typeof(context) = 'object'),
  CONSTRAINT cts_edit_session_expiry_ck CHECK (expires_at > created_at AND expires_at <= created_at + interval '12 hours'),
  CONSTRAINT cts_edit_session_correspondence_fk FOREIGN KEY (tenant_id, correspondence_id)
    REFERENCES app.cts_correspondence (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT cts_edit_session_user_fk FOREIGN KEY (tenant_id, user_id) REFERENCES app.app_user (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX cts_edit_session_open_idx ON app.cts_edit_session (tenant_id, correspondence_id) WHERE ended_at IS NULL;
CREATE TRIGGER cts_edit_session_audit AFTER INSERT OR UPDATE ON app.cts_edit_session
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit('tenant_id', 'id');

-- Word's way in: the session behind a secret, while it is open and not expired. Nothing else.
CREATE OR REPLACE FUNCTION app.cts_edit_session_lookup(p_token_hash bytea)
RETURNS TABLE (session_id uuid, tenant_id uuid, correspondence_id uuid, user_id uuid, context jsonb, expires_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT s.id, s.tenant_id, s.correspondence_id, s.user_id, s.context, s.expires_at
    FROM app.cts_edit_session s
    JOIN app.app_user u ON u.tenant_id = s.tenant_id AND u.id = s.user_id AND u.active
   WHERE s.token_hash = p_token_hash AND s.ended_at IS NULL AND s.expires_at > now();
$$;
REVOKE ALL ON FUNCTION app.cts_edit_session_lookup(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.cts_edit_session_lookup(bytea) TO app_rw;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['cts_file_version', 'cts_edit_session'] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY %I ON app.%I AS RESTRICTIVE FOR ALL TO app_rw, app_worker, app_ro
                     USING (tenant_id = (SELECT app.ctx_tenant())) WITH CHECK (tenant_id = (SELECT app.ctx_tenant()))$p$,
                   t || '_tenant_isolation', t);
    EXECUTE format('CREATE POLICY %I ON app.%I FOR ALL TO app_worker USING (true) WITH CHECK (true)', t || '_worker', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON app.%I TO app_worker', t);
  END LOOP;
END
$$;

-- Versions: read by whoever can read the letter; added by the module under the same check
-- (who may edit, and when, is the module's rule).
CREATE POLICY cts_file_version_follows_letter ON app.cts_file_version FOR SELECT TO app_rw, app_ro
  USING (app.cts_can_read(tenant_id, correspondence_id));
CREATE POLICY cts_file_version_add ON app.cts_file_version FOR INSERT TO app_rw
  WITH CHECK (created_by = app.ctx_user() AND app.cts_can_read(tenant_id, correspondence_id));
GRANT SELECT, INSERT ON app.cts_file_version TO app_rw;
GRANT SELECT ON app.cts_file_version TO app_ro;

-- Sessions: everyone who can read the letter sees who has it open (the lock); a person starts
-- and ends only their own.
CREATE POLICY cts_edit_session_read ON app.cts_edit_session FOR SELECT TO app_rw, app_ro
  USING (app.cts_can_read(tenant_id, correspondence_id));
CREATE POLICY cts_edit_session_own ON app.cts_edit_session FOR INSERT TO app_rw
  WITH CHECK (user_id = app.ctx_user() AND app.cts_can_read(tenant_id, correspondence_id));
CREATE POLICY cts_edit_session_end ON app.cts_edit_session FOR UPDATE TO app_rw
  USING (user_id = app.ctx_user()) WITH CHECK (user_id = app.ctx_user());
GRANT SELECT, INSERT, UPDATE (ended_at, expires_at) ON app.cts_edit_session TO app_rw;
GRANT SELECT ON app.cts_edit_session TO app_ro;

-- Down Migration
DROP FUNCTION IF EXISTS app.cts_edit_session_lookup(bytea);
DROP TABLE IF EXISTS app.cts_edit_session;
DROP TABLE IF EXISTS app.cts_file_version;
