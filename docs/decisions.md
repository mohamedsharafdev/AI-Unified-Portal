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

## Phase 1: shared engines

- **Definitions are versioned JSON, frozen once published** (`tg_definition_version_guard`), with maker-checker as a CHECK (`published_by <> created_by`). Running requests keep the version they started with.
- **Change:** approval flows are one JSON spec per definition version (stages, approver rules, conditions, escalation) instead of `approval_stage_def` and `approval_matrix_rule` tables. The Studio edits one document, Git diffs stay readable, and the snapshot taken at submit is the same shape. Trade-off: no SQL-level FK from a stage to a user or group; the spec is validated on save and on publish, and approvers are resolved and checked at submit.
- **Change:** our own small expression language (parser, no `eval`, size and depth limits) instead of filtrex. One implementation shared by the Renderer, approval conditions and the Studio validator, and it can list the fields an expression reads (for "field in use" checks).
- **Segregation of duties** is enforced in the database: the requester, someone acting on their behalf, or their delegate cannot approve (`tg_approval_decision_check`).
- **SLA:** business calendars convert wall-clock working hours per day, so DST days are correct. Pause stores remaining business seconds. A stage timer's target comes from the approval stage (`slaMinutes`). The SLA consumer runs at concurrency 1 per worker and leaves a "met" tombstone when a stop arrives before its start, so a late start cannot create a live timer. Stages without an SLA never create a timer (`approval.step_closed.v1` carries `has_sla`).
- **Notifications:** logic-less templates (`{{ path }}`, HTML-escaped), one body per locale with an English fallback. Messages are planned from events into `notification_message` (unique per event, template, recipient) and delivered by a poller with retries. A channel without an adapter (SMS, Teams before Phase 11) is marked `skipped`, never silently dropped.
- **Attachments:** bytes never pass through the API (signed PUT and GET URLs, 5 minutes). Executable types are refused before upload. A file is downloadable only after ClamAV says clean and the checksum matches the declared one; infected or mismatched files move to `quarantine/`. Only the worker role can set a verdict, and a verdict is final. Every download is read-audited.
- **Renderer:** form definitions are validated against a field type registry; type modules add field types by registering them. Conditions may only read fields declared earlier in the form, so they cannot form cycles. Values of hidden fields are dropped, never stored. Drafts may be incomplete but never invalid.
- **BaseTask:** task types plug in through `TaskTypeRegistry` (one handler per class, called in the same transaction as the task row). The engines never name a task class; the Phase 1 gate test checks the source for it. Customer 360 is an interface with registered providers; each runs in a savepoint so one failing module does not fail the view.
- **Request data lives in the type's extension table** (through its handler), as the brief places `form_data` on `workflow_case`. No platform-level `form_data` table was added.
- **Catalog visibility** is filtered in application SQL by audience (everyone, group, role, company). Catalog definitions are readable by any user of the tenant (they are not sensitive); writes need `platform.catalog_admin` and RLS enforces the same rule.
- **Global search** runs through `app.search_task_ids()`, a `SECURITY DEFINER` function that applies the task visibility rules itself. Reason: under RLS, PostgreSQL uses an index condition before the policies only if its operator is LEAKPROOF; full-text `@@` and `LIKE` are not, so search scanned the whole tenant (19 s on 1M tasks). Marking them LEAKPROOF needs superuser, which managed PostgreSQL does not grant. Trade-off: the visibility rules exist twice (task policies and the function); `test/db/search-visibility.test.ts` pins them together for nine kinds of user, and the API re-reads the result page from `task` under RLS. `task_search` carries copies of the visibility keys, maintained by the same trigger as the document.
- **Search order is newest first**, not relevance: relevance cannot be keyset-paged stably and users mostly look for recent requests. Number search needs the prefix and at least 3 digits.
- **Approver visibility** on `task` is `id IN (SELECT app.approver_task_ids())`: computed once per query and probed through a hash, instead of a function call per row (19 s to under 1 s on 1M tasks before the search change above).
- **Change (Phase 0 fix):** `app.uuid_v7()` had a `SET search_path` clause, which made it fail inside parallel queries ("cannot start commands during a parallel operation"). Migration 0108 removes the clause and schema-qualifies every call instead, so it is also inlined. Writes were never affected (INSERT plans are not parallel).

## Phase 2: portal

- **Browser app, same origin as the API.** React 19 + Mantine 9 + TanStack Query, built by Vite to static files. Same origin means no CORS for the API and cookies are not needed at all.
- **Tokens in memory only.** Authorization code flow with PKCE (oidc-client-ts); access and refresh tokens never reach localStorage or sessionStorage, so an XSS cannot lift a stored token. Cost: a full page reload signs in again (silent when the IdP session is alive).
- **Users created at first sign-in, groups synced from the IdP** (approved data model change). Only groups that carry an IdP id are synced; groups made in the portal are left alone. A missing groups claim changes nothing.
- **`workflow_case` closes when its approval ends** (approved data model change). Approved or rejected closes the request; the outcome is kept on the case.
- **One form runtime for browser and server.** `src/platform/shared/form-runtime` runs in both, so what the form shows and requires is what the API accepts. A dependency-cruiser rule keeps that folder free of server imports.
- **Native date inputs** instead of a date picker library: about 40 KB less on first load; the cost is that the picker follows the browser's language.
- **Design system approved 8 Dec 2026** ("Services Portal design system" artifact); tokens live in `web/src/theme/theme.ts` and screens never pick colours or sizes themselves.

## Phase 3: Studio

- **Design-time roles are separate from run-time roles** (admin, designer, publisher, auditor), always time-limited, scoped to an app or a service, and reach the request context only as Studio roles. A Studio role never grants access to anyone's requests.
- **Every change is a change request** (a reviewed set of draft versions). The author cannot publish their own change (maker-checker in the database), and every Studio action is in `studio_audit`.
- **Modules register their own Studio editors** (`registerStudioModule` on the web, `TypeSettingsRegistry` on the server), so the Studio edits everything configurable in every module without knowing the modules. No free scripting.
- **Packages** (`unified-portal/studio-package`, format 1) move definitions between environments as a new change request, so production only changes through review.

## Phase 4: Case Workflow

- **Approved decision 1:** `case_type_id` dropped. The service version already pins form and workflow; per-type settings live in `service_version.type_settings`.
- **Approved decision 2:** fulfilment child tasks are created when a request is approved (`case_fulfilment`).
- One `case_task` row per approval stage occurrence, so returns and resubmits keep their history.
- **Separation of duties:** your own requests never appear as approval work, even through a delegation.
- **One catalog on Home** is the only place to start a request; services are grouped by module, then category, and found by names, descriptions and keywords in both languages (migration 0402).

## Phase 5: people, notifications, insights, settings, freeze

- **Directory sync reads Microsoft Graph with one multi-tenant app registration** (client credentials per customer tenant, after their admin consents). No per-tenant secrets are stored. A department or manager corrected by hand survives syncs (source column `manual`). People removed from the directory are deactivated, never deleted, so their history stays.
- **Department head rule** walks up the org tree to the first department with a head who is not the requester.
- **Delegation during leave** is a Case Workflow setting (`typeSettings.absence`) naming the form's first-day, last-day and stand-in fields. It is created on approval for whole days in the tenant's time zone, falls back to the manager, and skips (does not overwrite) an overlapping delegation.
- **Notification templates** have a condition (same expression language) so one event can send different messages (for example approved vs rejected). Teams goes through a bot webhook; without it Teams messages are visibly `skipped`.
- **Dashboard and reports read tenant-wide on the worker pool in read-only transactions** (`readTenantWide`) instead of widening `app_rw`'s policies. Readers are tenant-wide Studio admins and auditors only.
- **Reports are module-owned** (`ReportRegistry`): the insights area never reads module tables; it calls functions the owners provide.
- **Activity log** combines audit rows with approval decisions, limited to an allowlist of tables and summary keys in SQL, so no internal or sensitive columns leak.
- **Tenant branding** picks from the design system's validated accents (contrast checked) rather than any colour, so a tenant cannot make the portal unreadable. Logos are checked by their bytes, at most 256 KB, served with a sandbox CSP.
- **Custom domain** needs a DNS TXT proof before the host resolves to the tenant; TLS and routing for the host stay an operations step.
- **Freeze performance work:** dashboard, overdue and report queries rewritten with partial indexes (migration 0504) after the 1.2M-task review; `app.task_is_late()` has no SET clause so it is inlined. The yearly report takes about 1 s at 1M tasks (budget 2 s).
- **Monitoring** through `app.ops_health()` (counts only, `app_ro` only) and an exit-code script any monitoring system can run, instead of adding a metrics endpoint to the public API.
- **Autovacuum** tuned per table for the high-churn tables (migration 0507).
- **Audit hash chain:** not built (decided at the freeze). Partitions are append-only and no runtime role writes `sys_audit`; revisit only if an auditor requires it.
- **Shared contracts declared v1** ([contracts-v1.md](contracts-v1.md)), pinned by a test.

## Word documents (platform/documents)

- **Shared platform area, not part of a module.** Word templates and the documents made from them live in `src/platform/documents`, so every app (Case Workflow today, later modules) gets them with no code of its own. Templates attach to a service, the same way forms and workflows do.
- **The template is the customer's own Word file.** Anything can be in it; `{{tags}}` mark where answers go, even when Word splits a tag across formatting. Each tag is mapped to a form answer, a request or requester detail (number, dates, name, department, job title…), today's date or fixed text. Tags named like a field are mapped automatically.
- **Mapping happens while the service is designed:** "Word documents" is a step of the Studio's service design (after the approval, before review), and also on the service's page. While a service is being designed, its new form's fields are offered (with the published form's, so older requests still fill).
- **Template versions have their own maker-checker** (a designer uploads and maps, a different person with the publisher role publishes; published versions are frozen) instead of going through the service's change request, so a letter can be prepared, corrected or switched off without re-publishing the service. A request keeps the version that was published when it was approved.
- **No signatures or stamps.** Built first, then removed at Mohamed's request: the table at the bottom shows, for each stage that approved, the approver's name, department, and the date and time in one cell ("Signed on"), in the tenant's time zone. On-behalf decisions show "on behalf of". The title is "Approvals" / "الاعتمادات".
- **The table always sits at the bottom of the last page** (a floating table anchored to the bottom margin, so the page margin is the space under it; the text above flows around it), in the letter's own font.
- **The document language follows the uploaded file** (Arabic or English, detected from its text; changeable in the editor). It decides the table's direction and labels and the date format.
- **Documents are made by the worker when a request is approved** (`approval.completed.v1`, outcome approved), as Word and then as a locked PDF. People only ever download the PDF: once the request is complete, a **Download PDF** button sits next to **Print** on the request page, and the Documents card lists each letter. The Word file is kept in the database as the source and is not offered for download, so the delivered letter cannot be edited. A service without an approval step makes no document yet. A failed template is recorded with its error and does not stop the others. Each download is written to the read audit.
- **PDF with LibreOffice on the worker** (headless `soffice`, a temporary profile per conversion, `DOCUMENTS_PDF_CONVERTER`), rather than a paid conversion service or a second rendering engine: the PDF looks like the Word file. The PDF is exported with permissions restricted (no changes, no copying, printing allowed) under a random permissions password that is never stored. This stops casual editing in PDF readers; it is not a digital signature. Without LibreOffice no PDF is made, and the request page says the PDF is not ready. The first conversion after the worker starts takes several seconds (LibreOffice starting); it runs inside the event's transaction, acceptable at today's volumes, and the first thing to move to its own job if volumes grow.
- **Files stored in the database (`document_blob`, bytea): templates up to 2 MB, generated documents up to 10 MB.** Same backups, same tenant isolation (RLS), no extra storage service. Files are checked by their bytes (Word files with macros are refused).
