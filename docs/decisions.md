# Design decisions and changes from the brief

Each decision names its trade-off. "Change" marks a difference from PROJECT_PROMPT.md.

## Tenancy (SaaS)

- **Shared schema, `tenant_id` on every tenant-owned row, RLS keyed on `app.tenant_id`.** Chosen over schema-per-tenant or database-per-tenant: one migration path and cheap tenants. Trade-off: isolation depends on RLS being right, so tenant isolation is a RESTRICTIVE policy, every FK includes `tenant_id`, and tests try cross-tenant reads and writes. A large customer can still move to its own database later.
- **Change:** `company_id` stays as a sub-division inside a tenant. The RLS context carries `app.company_ids` (an array) instead of one `app.company_id`, because a user can work for several companies.
- **Change:** primary keys are `(tenant_id, id)` and the class-consistency key is `UNIQUE (tenant_id, id, sys_class_name)` instead of `UNIQUE (id, sys_class_name)`. Same guarantee, plus tenant safety on every reference.

## Identity

- **The token issuer selects the tenant** (`tenant_idp`), and only after the signature is verified against that tenant's JWKS is anything trusted. Tenant never comes from a header.
- The principal (companies, groups, roles) is resolved in one `SECURITY DEFINER` call and cached for 60 s. Trade-off: revocation lag up to 60 s per API node; configurable.
- **Change:** the identity cache tables (`app_user_company`, `app_group_member`, `app_role_grant`, `tenant_idp`) moved from Phase 1 into Phase 0 because RLS needs them from the first request.

## Base Task

- **Numbers are assigned by the database** when a task leaves `draft` (`task_number_required_ck`). Clients cannot set or change them. One counter row per tenant and prefix, updated in place: unique and gap-free, at the cost of serialising number assignment per tenant and prefix.
- **Hierarchy changes take a per-tenant advisory lock** so two concurrent moves cannot build a cycle. Trade-off: parent changes in one tenant are serialised (rare operation).
- **Extension tables register through `app.register_extension_table()`**, which verifies the composite FK and CHECK and attaches guard, audit and RLS triggers uniformly.
- Runtime role `app_rw` has no DELETE on `task`: removal is soft delete, then a purge job (Phase 1 with retention per class).

## Audit

- `sys_audit` is partitioned monthly from day one (append-only, largest table, retention by whole months). Writes go only through `SECURITY DEFINER` functions; no runtime role holds a privilege on it.
- Hash chain: not built yet. Partitions are immutable through triggers; a hash chain adds a per-tenant serialisation point. Revisit in Phase 5 if auditors require it.

## Events

- The outbox is written by triggers on `task` (`task.created.v1`, `task.state_changed.v1`, `task.assigned.v1`, `task.deleted.v1`), so no code path can change a task without its event.
- **Change:** `outbox_event.seq` (identity) added: UUID v7 only orders to the millisecond and one transaction often writes several events in the same millisecond.
- Delivery: lease-based claim with `FOR UPDATE SKIP LOCKED`, one BullMQ queue per consumer, consumer dedupe through `processed_event` in the same transaction as the side effect. At-least-once delivery, exactly-once effects.
- **Change:** a fifth DB role, `app_worker`, for workers. Workers need cross-company access inside a tenant and the outbox functions; giving that to `app_rw` would widen the API's privileges.

## Idempotency

- The key row is written inside the request transaction and completed in the same transaction, so a key exists only if the business change committed. A concurrent duplicate waits on the key, then replays. A deferred constraint refuses to commit a key without a response.

## Tooling

- Migrations: `node-pg-migrate` with plain SQL files (up and down in one file). SQL stays readable and reviewable; CI proves reversibility.
- Boundaries: `dependency-cruiser` for imports, plus `scripts/check-table-ownership.mjs` for SQL table references, which import rules cannot see.
