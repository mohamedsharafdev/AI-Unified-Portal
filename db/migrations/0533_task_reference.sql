-- Up Migration
-- The reference a person knows an item by, when it is not the task number: a memo (and each copy
-- delivered to someone) is known by its official reference, SHORT/YEAR/COUNTER. Notifications use it.
-- NULL when the item has none (it is not correspondence, or the memo has no official number yet).
CREATE FUNCTION app.task_reference(p_tenant uuid, p_task uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT c.reference_no
    FROM app.cts_correspondence c
   WHERE c.tenant_id = p_tenant
     AND c.id = coalesce((SELECT d.correspondence_id FROM app.cts_delivery d WHERE d.tenant_id = p_tenant AND d.id = p_task), p_task)
$$;
REVOKE ALL ON FUNCTION app.task_reference(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.task_reference(uuid, uuid) TO app_rw, app_worker;

-- Down Migration
DROP FUNCTION app.task_reference(uuid, uuid);
