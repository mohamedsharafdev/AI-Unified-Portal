-- Up Migration
-- Fix: app.uuid_v7() was a VOLATILE SQL function with a SET search_path clause
-- and marked PARALLEL SAFE. A SET clause stops inlining, and a non-inlined
-- volatile SQL function cannot run while a query is in parallel mode ("cannot
-- start commands during a parallel operation"), so any parallel SELECT or
-- CREATE TABLE AS calling it failed. Found while seeding 1M rows for the
-- EXPLAIN baselines. INSERT plans are never parallel in PostgreSQL 16, so
-- writes were not affected.
-- Fix: no SET clause, every function and operator schema-qualified (same
-- protection against search_path hijacking), so the planner inlines it.
ALTER FUNCTION app.uuid_v7() RESET ALL;
CREATE OR REPLACE FUNCTION app.uuid_v7() RETURNS uuid
LANGUAGE sql VOLATILE PARALLEL SAFE
AS $$
  SELECT pg_catalog.encode(
    pg_catalog.set_bit(
      pg_catalog.set_bit(
        pg_catalog.overlay(
          pg_catalog.uuid_send(pg_catalog.gen_random_uuid()),
          pg_catalog.substr(
            pg_catalog.int8send(
              pg_catalog.floor(pg_catalog.date_part('epoch', pg_catalog.clock_timestamp()) OPERATOR(pg_catalog.*) 1000)::bigint),
            3),
          1, 6),
        52, 1),
      53, 1),
    'hex')::uuid;
$$;

-- Down Migration
CREATE OR REPLACE FUNCTION app.uuid_v7() RETURNS uuid
LANGUAGE sql VOLATILE PARALLEL SAFE
SET search_path = pg_catalog, public
AS $$
  SELECT encode(
    set_bit(
      set_bit(
        overlay(uuid_send(gen_random_uuid())
                PLACING substring(int8send(floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint) FROM 3)
                FROM 1 FOR 6),
        52, 1),
      53, 1),
    'hex')::uuid;
$$;
