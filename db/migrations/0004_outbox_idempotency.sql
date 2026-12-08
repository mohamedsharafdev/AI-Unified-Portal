-- Up Migration
-- Transactional outbox, consumer dedupe and HTTP idempotency keys.
--
-- Outbox delivery is at-least-once with a lease:
--   1. outbox_claim() picks due rows with FOR UPDATE SKIP LOCKED and pushes
--      available_at forward by the lease, then commits (short transaction).
--   2. The relay publishes to BullMQ.
--   3. outbox_mark_published() stamps published_at.
-- A crash between 2 and 3 lets the lease expire and the row is delivered again.
-- Consumers dedupe through processed_event in the same transaction as their effect.

SET LOCAL lock_timeout = '5s';

CREATE TABLE app.outbox_event (
  id              uuid        NOT NULL DEFAULT app.uuid_v7(),
  -- Commit-independent write order. UUID v7 only orders to the millisecond, and
  -- one transaction often writes several events in the same millisecond.
  seq             bigint      GENERATED ALWAYS AS IDENTITY,
  tenant_id       uuid        NOT NULL,
  event_type      text        NOT NULL,
  aggregate_type  text        NOT NULL,
  aggregate_id    uuid        NOT NULL,
  payload         jsonb       NOT NULL,
  headers         jsonb       NOT NULL DEFAULT '{}'::jsonb,
  occurred_at     timestamptz NOT NULL DEFAULT now(),
  available_at    timestamptz NOT NULL DEFAULT now(),
  -- NULL until the relay confirms publication.
  published_at    timestamptz,
  attempts        integer     NOT NULL DEFAULT 0,
  -- NULL unless the last publish attempt failed.
  last_error      text,
  CONSTRAINT outbox_event_pkey PRIMARY KEY (id),
  CONSTRAINT outbox_event_type_ck CHECK (event_type ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+\.v[1-9][0-9]*$'),
  CONSTRAINT outbox_event_payload_ck CHECK (jsonb_typeof(payload) = 'object'),
  CONSTRAINT outbox_event_attempts_ck CHECK (attempts >= 0),
  CONSTRAINT outbox_event_tenant_fk FOREIGN KEY (tenant_id) REFERENCES app.tenant (id) ON DELETE RESTRICT
);
-- Relay scan: only unpublished rows, in due order. Stays small because
-- published rows leave the index.
CREATE INDEX outbox_event_pending_idx ON app.outbox_event (available_at, seq) WHERE published_at IS NULL;
-- Purge of published rows.
CREATE INDEX outbox_event_published_idx ON app.outbox_event (published_at) WHERE published_at IS NOT NULL;

ALTER TABLE app.outbox_event ENABLE ROW LEVEL SECURITY;
CREATE POLICY outbox_event_tenant_insert ON app.outbox_event FOR INSERT TO app_rw, app_worker
  WITH CHECK (tenant_id = (SELECT app.ctx_tenant()));
GRANT INSERT ON app.outbox_event TO app_rw, app_worker;

-- Writes an event in the caller's transaction. Used by triggers and services.
CREATE OR REPLACE FUNCTION app.emit_event(
  p_event_type text, p_aggregate_type text, p_aggregate_id uuid, p_tenant_id uuid, p_payload jsonb
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  v_id uuid;
BEGIN
  IF p_tenant_id IS DISTINCT FROM app.ctx_tenant() AND app.ctx_tenant() IS NOT NULL THEN
    RAISE EXCEPTION 'event tenant does not match request tenant' USING ERRCODE = '42501';
  END IF;
  INSERT INTO app.outbox_event (tenant_id, event_type, aggregate_type, aggregate_id, payload, headers)
  VALUES (p_tenant_id, p_event_type, p_aggregate_type, p_aggregate_id, p_payload,
          jsonb_strip_nulls(jsonb_build_object('actor_id', app.ctx_user(), 'request_id', app.ctx_request_id())))
  RETURNING id INTO v_id;
  RETURN v_id;
END
$$;

CREATE OR REPLACE FUNCTION app.outbox_claim(p_limit integer, p_lease interval)
RETURNS SETOF app.outbox_event
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  WITH due AS (
    SELECT id FROM app.outbox_event
    WHERE published_at IS NULL AND available_at <= now()
    ORDER BY available_at, seq
    LIMIT p_limit
    FOR UPDATE SKIP LOCKED
  )
  UPDATE app.outbox_event o
     SET available_at = now() + p_lease,
         attempts = o.attempts + 1
    FROM due
   WHERE o.id = due.id
  RETURNING o.*;
$$;

CREATE OR REPLACE FUNCTION app.outbox_mark_published(p_ids uuid[]) RETURNS integer
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  WITH upd AS (
    UPDATE app.outbox_event SET published_at = now(), last_error = NULL
     WHERE id = ANY (p_ids) AND published_at IS NULL
    RETURNING 1)
  SELECT count(*)::integer FROM upd;
$$;

CREATE OR REPLACE FUNCTION app.outbox_mark_failed(p_id uuid, p_error text, p_retry_at timestamptz) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  UPDATE app.outbox_event SET last_error = left(p_error, 2000), available_at = p_retry_at
   WHERE id = p_id AND published_at IS NULL;
$$;

CREATE OR REPLACE FUNCTION app.outbox_purge(p_older_than interval, p_batch integer DEFAULT 5000) RETURNS integer
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  WITH victims AS (
    SELECT id FROM app.outbox_event
     WHERE published_at IS NOT NULL AND published_at < now() - p_older_than
     LIMIT p_batch FOR UPDATE SKIP LOCKED),
  del AS (DELETE FROM app.outbox_event o USING victims v WHERE o.id = v.id RETURNING 1)
  SELECT count(*)::integer FROM del;
$$;

GRANT EXECUTE ON FUNCTION app.emit_event(text, text, uuid, uuid, jsonb) TO app_rw, app_worker;
GRANT EXECUTE ON FUNCTION app.outbox_claim(integer, interval), app.outbox_mark_published(uuid[]),
  app.outbox_mark_failed(uuid, text, timestamptz), app.outbox_purge(interval, integer) TO app_worker;

-- Consumer-side dedupe. A consumer inserts (consumer, event_id) in the same
-- transaction as its side effect; a conflict means "already processed".
CREATE TABLE app.processed_event (
  consumer      text        NOT NULL,
  event_id      uuid        NOT NULL,
  tenant_id     uuid        NOT NULL,
  processed_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT processed_event_pkey PRIMARY KEY (consumer, event_id),
  CONSTRAINT processed_event_consumer_ck CHECK (consumer ~ '^[a-z][a-z0-9_.-]{1,99}$'),
  CONSTRAINT processed_event_tenant_fk FOREIGN KEY (tenant_id) REFERENCES app.tenant (id) ON DELETE RESTRICT
);
CREATE INDEX processed_event_age_idx ON app.processed_event (processed_at);

ALTER TABLE app.processed_event ENABLE ROW LEVEL SECURITY;
CREATE POLICY processed_event_tenant ON app.processed_event FOR ALL TO app_rw, app_worker
  USING (tenant_id = (SELECT app.ctx_tenant())) WITH CHECK (tenant_id = (SELECT app.ctx_tenant()));
GRANT SELECT, INSERT ON app.processed_event TO app_rw, app_worker;

-- Returns true the first time a consumer sees an event, false on redelivery.
CREATE OR REPLACE FUNCTION app.claim_event(p_consumer text, p_event_id uuid) RETURNS boolean
LANGUAGE plpgsql SET search_path = pg_catalog, app AS $$
DECLARE
  inserted integer;
BEGIN
  INSERT INTO app.processed_event (consumer, event_id, tenant_id)
  VALUES (p_consumer, p_event_id, app.ctx_tenant())
  ON CONFLICT (consumer, event_id) DO NOTHING;
  GET DIAGNOSTICS inserted = ROW_COUNT;
  RETURN inserted = 1;
END
$$;
GRANT EXECUTE ON FUNCTION app.claim_event(text, uuid) TO app_rw, app_worker;

-- HTTP Idempotency-Key. The key row is inserted at the start of the request
-- transaction and completed at its end, in the same transaction as the business
-- change. A concurrent duplicate blocks on the key, then replays the stored
-- response. A failed request rolls the key back, so the client can retry.
CREATE TABLE app.idempotency_key (
  tenant_id        uuid        NOT NULL,
  user_id          uuid        NOT NULL,
  key              text        NOT NULL,
  method           text        NOT NULL,
  path             text        NOT NULL,
  request_hash     text        NOT NULL,
  -- NULL only inside the request transaction that owns the key; never committed as NULL
  -- because completion happens in the same transaction (enforced by the deferred check below).
  response_status  integer,
  response_body    jsonb,
  created_at       timestamptz NOT NULL DEFAULT now(),
  expires_at       timestamptz NOT NULL DEFAULT now() + interval '24 hours',
  CONSTRAINT idempotency_key_pkey PRIMARY KEY (tenant_id, user_id, key),
  CONSTRAINT idempotency_key_key_ck CHECK (key ~ '^[A-Za-z0-9_.:-]{8,255}$'),
  CONSTRAINT idempotency_key_method_ck CHECK (method IN ('POST', 'PUT', 'PATCH', 'DELETE')),
  CONSTRAINT idempotency_key_status_ck CHECK (response_status IS NULL OR response_status BETWEEN 100 AND 599),
  CONSTRAINT idempotency_key_tenant_fk FOREIGN KEY (tenant_id) REFERENCES app.tenant (id) ON DELETE RESTRICT,
  CONSTRAINT idempotency_key_user_fk FOREIGN KEY (tenant_id, user_id) REFERENCES app.app_user (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX idempotency_key_expiry_idx ON app.idempotency_key (expires_at);

CREATE OR REPLACE FUNCTION app.tg_idempotency_completed() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.idempotency_key
              WHERE tenant_id = NEW.tenant_id AND user_id = NEW.user_id AND key = NEW.key
                AND response_status IS NULL) THEN
    RAISE EXCEPTION 'idempotency key % committed without a response', NEW.key
      USING ERRCODE = '23514', CONSTRAINT = 'idempotency_key_completed';
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER idempotency_key_completed AFTER INSERT ON app.idempotency_key
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.tg_idempotency_completed();

ALTER TABLE app.idempotency_key ENABLE ROW LEVEL SECURITY;
CREATE POLICY idempotency_key_owner ON app.idempotency_key FOR ALL TO app_rw
  USING (tenant_id = (SELECT app.ctx_tenant()) AND user_id = (SELECT app.ctx_user()))
  WITH CHECK (tenant_id = (SELECT app.ctx_tenant()) AND user_id = (SELECT app.ctx_user()));
GRANT SELECT, INSERT, UPDATE ON app.idempotency_key TO app_rw;

CREATE OR REPLACE FUNCTION app.idempotency_purge(p_batch integer DEFAULT 5000) RETURNS integer
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  WITH victims AS (
    SELECT tenant_id, user_id, key FROM app.idempotency_key WHERE expires_at < now()
    LIMIT p_batch FOR UPDATE SKIP LOCKED),
  del AS (
    DELETE FROM app.idempotency_key k USING victims v
     WHERE k.tenant_id = v.tenant_id AND k.user_id = v.user_id AND k.key = v.key RETURNING 1)
  SELECT count(*)::integer FROM del;
$$;
CREATE OR REPLACE FUNCTION app.processed_event_purge(p_older_than interval, p_batch integer DEFAULT 5000) RETURNS integer
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  WITH victims AS (
    SELECT consumer, event_id FROM app.processed_event WHERE processed_at < now() - p_older_than
    LIMIT p_batch FOR UPDATE SKIP LOCKED),
  del AS (
    DELETE FROM app.processed_event p USING victims v
     WHERE p.consumer = v.consumer AND p.event_id = v.event_id RETURNING 1)
  SELECT count(*)::integer FROM del;
$$;
GRANT EXECUTE ON FUNCTION app.idempotency_purge(integer), app.processed_event_purge(interval, integer) TO app_worker;

-- Down Migration
DROP FUNCTION IF EXISTS app.processed_event_purge(interval, integer);
DROP FUNCTION IF EXISTS app.idempotency_purge(integer);
DROP TABLE IF EXISTS app.idempotency_key;
DROP FUNCTION IF EXISTS app.tg_idempotency_completed();
DROP FUNCTION IF EXISTS app.claim_event(text, uuid);
DROP TABLE IF EXISTS app.processed_event;
DROP FUNCTION IF EXISTS app.outbox_purge(interval, integer);
DROP FUNCTION IF EXISTS app.outbox_mark_failed(uuid, text, timestamptz);
DROP FUNCTION IF EXISTS app.outbox_mark_published(uuid[]);
DROP FUNCTION IF EXISTS app.outbox_claim(integer, interval);
DROP FUNCTION IF EXISTS app.emit_event(text, text, uuid, uuid, jsonb);
DROP TABLE IF EXISTS app.outbox_event;
