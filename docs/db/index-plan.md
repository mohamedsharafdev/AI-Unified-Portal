# Index plan

Every index matches a query the product runs. All list queries use keyset pagination (`WHERE (created_at, id) < ($1, $2) ORDER BY created_at DESC, id DESC LIMIT n`), never OFFSET.

## task

| Index | Query it serves | Notes |
| --- | --- | --- |
| `task_pkey (tenant_id, id)` | Open a task; FK target for children | RLS always adds `tenant_id`, so the tenant prefix costs nothing |
| `task_number_uk (tenant_id, number)` | Find by number; search exact-number hit | Unique: numbering guarantee |
| `task_class_uk (tenant_id, id, sys_class_name)` | Target of extension composite FKs | Needed by the class-consistency rule |
| `task_my_requests_idx (tenant_id, opened_by, created_at DESC, id DESC) WHERE deleted_at IS NULL` | Portal "My requests" | Keyset order matches the index |
| `task_assigned_idx (tenant_id, assigned_to, state, updated_at DESC) WHERE deleted_at IS NULL AND assigned_to IS NOT NULL` | "Assigned to me" per state | Partial: unassigned rows excluded |
| `task_group_queue_idx (tenant_id, assignment_group_id, state, updated_at DESC) WHERE ... NOT NULL` | Group queues | Partial |
| `task_children_idx (tenant_id, parent_id) WHERE parent_id IS NOT NULL` | Parent-child resolver; FK check on parent delete | Partial: most tasks are roots |
| `task_closed_idx (tenant_id, closed_at) WHERE closed_at IS NOT NULL AND legal_hold = false` | Retention purge scan | Rows on legal hold never appear |

The approval Inbox is served by Phase 1 tables (`approval_step`), not by `task`.

### Deliberately not created

| Candidate | Why not |
| --- | --- |
| `(tenant_id, company_id)` | Company is always combined with a more selective column; companies are never deleted (RESTRICT FK check is rare) |
| `(tenant_id, state)` alone | Low selectivity; state filters always come with assignee, group or opener |
| `(tenant_id, priority)` | Low selectivity; used only as a filter on already narrow lists |
| `(tenant_id, sys_class_name)` | Covered by class-specific extension tables and by `task_class_uk` |
| `cmdb_ci_id` | Added with the FK in Phase 6 when CMDB queries exist |
| GIN on `short_description` | Search goes through `task_search` (Phase 1) |

## Platform tables

| Index | Query |
| --- | --- |
| `outbox_event_pending_idx (available_at, seq) WHERE published_at IS NULL` | Relay claim; stays tiny because published rows leave it |
| `outbox_event_published_idx (published_at) WHERE published_at IS NOT NULL` | Purge after 7 days |
| `processed_event_pkey (consumer, event_id)` | Dedupe check on every consumed event |
| `processed_event_age_idx (processed_at)` | Purge |
| `idempotency_key_pkey (tenant_id, user_id, key)` | Key lookup on every POST |
| `idempotency_key_expiry_idx (expires_at)` | Purge |
| `sys_audit_row_idx (tenant_id, table_name, row_pk->>'id', occurred_at)` | "History of this record" |
| `sys_audit_actor_idx (tenant_id, actor_id, occurred_at)` | "What did this user do" |
| membership indexes on `app_group_member`, `app_user_company`, `app_role_grant` | `resolve_principal()` on login and cache refresh |

## Partitioning threshold

`task` and its extension tables stay unpartitioned. Revisit at about 50M rows in `task` or when autovacuum on `task` cannot keep up. Keys are already UUID v7 (time ordered) and `created_at` is present, so range partitioning by `created_at` is possible later. `sys_audit` is partitioned monthly from day one because it is append-only, the largest table, and retention drops whole months.
