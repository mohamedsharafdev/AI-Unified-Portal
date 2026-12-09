-- Lists foreign keys in the app schema that have rows pointing at nothing. Such rows
-- can only exist if foreign keys were bypassed (session_replication_role = replica),
-- and they make a pg_restore fail. Prints nothing when the database is clean.
--   psql -f scripts/ops/check-foreign-keys.sql <db>
DO $$
DECLARE r record; n bigint; cond text;
BEGIN
  FOR r IN SELECT c.conname, c.conrelid::regclass AS src, c.confrelid::regclass AS dst,
                  (SELECT array_agg(a.attname ORDER BY k.i) FROM unnest(c.conkey) WITH ORDINALITY k(n,i) JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.n) sc,
                  (SELECT array_agg(a.attname ORDER BY k.i) FROM unnest(c.confkey) WITH ORDINALITY k(n,i) JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.n) dc
             FROM pg_constraint c JOIN pg_namespace ns ON ns.oid=c.connamespace
            WHERE c.contype='f' AND ns.nspname='app' AND NOT EXISTS (SELECT 1 FROM pg_inherits i WHERE i.inhrelid=c.conrelid)
  LOOP
    SELECT string_agg(format('d.%I = s.%I', r.dc[i], r.sc[i]), ' AND ') INTO cond FROM generate_subscripts(r.sc,1) i;
    EXECUTE format('SELECT count(*) FROM %s s WHERE %s AND NOT EXISTS (SELECT 1 FROM %s d WHERE %s)', r.src,
      (SELECT string_agg(format('s.%I IS NOT NULL', x), ' AND ') FROM unnest(r.sc) x), r.dst, cond) INTO n;
    IF n > 0 THEN RAISE NOTICE '% on %: % orphans', r.conname, r.src, n; END IF;
  END LOOP;
END $$;
