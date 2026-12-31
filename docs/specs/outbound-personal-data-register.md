# Outbound personal-data register

> Each tenant has a register of every flow that sends personal data from OpenWind to a system the
> tenant's admin installed: who receives it, what data, why, and that the receiver keeps a copy. The
> tenant's admin reads it and exports it as CSV or JSON.

status: approved
created: 2026-12-25
updated: 2026-12-27
approved: 2026-12-26 (owner, PrabhuVijit; Q-1 to Q-10 decided as proposed)
issue: #1599 (integration contract T21, part of #1505) (owner of the spec: PrabhuVijit; reviewer: abmish)
adr: ADR-012 Amendment 2 Decision C5 (accepted 2026-12-25) decides that the register exists; ADR-015 has a note on the register in its Decision section (Q-9, accepted and placed by the owner 2026-12-26)

---

## §G Goal

No personal data leaves OpenWind for a tenant-installed endpoint unless the tenant's register has a
live entry that names the recipient and the data. A tenant admin can answer "who receives our people's
data from OpenWind, and what?" from one screen and one file, which feeds the controller's own Art. 30
record and its answer to a data subject's Art. 15(1)(c) question about recipients. Nothing is built
yet; this spec says what the build (contract T21) must do. T21 comes before the contract's event
phase (T7) and email matching (T10).

## §C Constraints

| constraint    | value                                                                                                                                                                                                                                                                                                                                  |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| decided by    | ADR-012 Amendment 2 C5: registering a subscription or connector that sends an assignee's email adds an entry (purpose, recipient, data, that the receiver keeps its own copy); the register is built first because none exists. Integration contract R12 and T21                                                                       |
| roles         | OpenWind is the processor; the tenant is the controller (`docs/client-onboarding.md` §2). The register is the tenant's record of these flows, kept by the product. It is not OpenWind's own Art. 30(2) record (§6.1), which it feeds                                                                                                   |
| writers       | only the platform, as a side effect of an admin action (R2). No route creates or deletes an entry directly. A tenant admin may add the fields only the controller knows (legal basis, transfer, note) (R5)                                                                                                                             |
| readers       | a person with the tenant `admin` role in the tenant. No API key, not even one with the admin scope, and no service key (Q-6)                                                                                                                                                                                                           |
| data subjects | the register holds no data subject's value (no email, URL or reference that was sent), only the categories. It does hold the ids of the tenant admins who made the changes (R8)                                                                                                                                                        |
| tenancy       | tenant-scoped table under RLS (ADR-001); composite FKs `(tenant_id, …)` to each flow's own row                                                                                                                                                                                                                                         |
| analytics     | `-- analytics: excluded (compliance record of outbound flows; holds admin user ids; not a reporting source)`; the analytics grant-set test (`apps/api/tests/isolation/analytics-grant-set.isolation.test.ts`) does not change (ADR-001 Amendment 1)                                                                                    |
| erasure       | ADR-015: tenant purge deletes every entry; user erasure redacts the actor columns (sets them to `[REDACTED]`, no pseudonym kept). What a recipient already holds cannot be recalled (C5)                                                                                                                                               |
| export        | a server route, audited like the entity export (`export.requested`, `apps/api/src/routes/entity-types/export.ts`); a CSV cell that starts with a formula trigger is neutralised as `apps/admin-ui/src/pages/platform-admin/sandbox-handover-csv.ts` does                                                                               |
| non-goals     | notification e-mail (sub-processors, §6.2) (Q-7); the automation `webhook` action and non-write-back connector actions are outside T21 (Q-7) and covered by R10 (#1652); inbound-only connectors (R13 inbound webhook), which send nothing; OpenWind's own Art. 30(2) record across tenants; deciding a legal basis for the controller |

### Code facts this spec relies on (checked 2026-12-25)

| fact                                                                                                                                                                                                                             | where                                                                                                                                                        |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| every tenant-scoped base table must be in `PURGED_TENANT_TABLES` or `ERASURE_EXEMPT_TABLES`, or the guard fails naming it                                                                                                        | `apps/worker/src/tenant-purge.ts`, `apps/worker/tests/isolation/erasure-table-coverage-guard.isolation.test.ts`                                              |
| the full-coverage purge test seeds one row in every tenant table from a fixture and fails on a table the fixture misses                                                                                                          | `apps/worker/tests/isolation/tenant-purge-full-coverage.isolation.test.ts`, `fixtures/seed-every-tenant-table.sql`                                           |
| user-reference columns are found by name pattern (`created_by`, `approved_by`, `revoked_by`, `disabled_by`, `_user_id`, …); `retired_by` does **not** match it, so it must be listed in `USER_REFERENCE_COLUMNS_HANDLED` by hand | `apps/api/tests/isolation/erasure-user-column-coverage-guard.isolation.test.ts`, `USER_REFERENCE_COLUMNS_HANDLED` in `apps/api/src/services/user-erasure.ts` |
| the purge's privileged steps run in `withTenantPurgeContext` (`tenant_purge_role`, migration 0144)                                                                                                                               | `apps/worker/tests/isolation/tenant-purge-role.isolation.test.ts`                                                                                            |
| the entity export writes `export.requested` with format, filters and row count, never row values                                                                                                                                 | `apps/api/src/routes/entity-types/export.test.ts`                                                                                                            |
| `csv-stringify` (the API's CSV writer) does not neutralise formulas; the admin-ui handover CSV does (`FORMULA_TRIGGERS`)                                                                                                         | `apps/api/src/routes/entity-types/export.ts`, `sandbox-handover-csv.ts`                                                                                      |
| a connector installation is a `connector_credentials` row; a registered service is a `registered_services` row (`name`, `status`)                                                                                                | `packages/db/src/schema/platform.ts`                                                                                                                         |
| `event_subscriptions` and its delivery store are specified, not built                                                                                                                                                            | event-subscriptions spec (PR #1618, open), build #1237                                                                                                       |

## §I Interfaces

### Data categories (code-owned catalog)

A category is a kind of personal data an outbound payload can carry. The catalog lives in code, next
to the event and write-back schemas, so a payload field and its category change in one PR (V3). It is
the single list of personal-data fields per event type and connector output: other specs (event-subscriptions
R9, evidence-on-close R2) point at it rather than keep their own list.

| category             | what                                                                                 | sent in                                                             | data subjects                                                                                               | from                                      |
| -------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| `work_contact_email` | a work item assignee's email, and whether an email the service sent matched a person | `work_item.assigned` (and the match outcome on `work_item.created`) | the tenant's users                                                                                          | ADR-012 Amendment 2 C5; contract R12, T10 |
| `evidence_link_url`  | the URL given as evidence on a closing transition                                    | `work_item.transitioned`                                            | the tenant's users; may include anyone the link or its page names (customers, vendors, other third parties) | evidence-on-close R2                      |
| `evidence_reference` | the reference string given as evidence                                               | `work_item.transitioned`                                            | the tenant's users; may include anyone the text names                                                       | evidence-on-close R2                      |
| `free_text_note`     | a note written back to a source tool                                                 | connector write-back                                                | the tenant's users; may include anyone the text names                                                       | ADR-012 Amendment 2 C8; contract T19      |

Each category has a fixed default purpose text in the catalog (for `work_contact_email`: "routing work
back to the source system") and its data subjects, as in the table: free text an agent writes routinely
names customers, vendors or other third parties, so those categories say so.

### Flows

| flow kind            | the row it belongs to                            | recipient shown as                                                               | an entry exists when                                                                                                                                                                                                     |
| -------------------- | ------------------------------------------------ | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `event_subscription` | `event_subscriptions` (event-subscriptions spec) | the registered service's name, or "admin subscription"; plus the endpoint's host | the subscription is `active` or `disabled` (or a service's, `pending_approval` after an admin approved an earlier version) and its event types carry any category; a service's first entry waits for an admin's approval |
| `connector`          | `connector_credentials` (installation)           | the connector definition's name; plus the egress host(s)                         | the installation's declared outbound fields carry any category (a write-back connector with `note`)                                                                                                                      |

### Table `outbound_data_register_entries`

`-- analytics: excluded (compliance record of outbound flows; holds admin user ids; not a reporting source)`

| column                                                         | type and rule                                                                                                                                                                                                                                                                                               |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                                                           | uuid pk                                                                                                                                                                                                                                                                                                     |
| `tenant_id`                                                    | uuid not null, RLS                                                                                                                                                                                                                                                                                          |
| `flow_kind`                                                    | `event_subscription` \| `connector`                                                                                                                                                                                                                                                                         |
| `flow_id`                                                      | uuid not null: the subscription's or installation's id, kept as a plain value so every version outlives a deleted flow                                                                                                                                                                                      |
| `event_subscription_id`                                        | nullable; composite FK `(tenant_id, event_subscription_id)`, `ON DELETE SET NULL (event_subscription_id)`, so deleting the subscription clears only this column; set at write iff `flow_kind = event_subscription`. The column and FK are added by the event-subscriptions build, which creates that table  |
| `connector_installation_id`                                    | nullable; composite FK `(tenant_id, …)` to `connector_credentials`, `ON DELETE SET NULL (connector_installation_id)`; set at write iff `flow_kind = connector`                                                                                                                                              |
| `registered_service_id`                                        | nullable; composite FK; the service a subscription belongs to                                                                                                                                                                                                                                               |
| `recipient_name`                                               | text, the recipient's name when the entry was written (a later rename makes a new version, R4)                                                                                                                                                                                                              |
| `recipient_hosts`                                              | text[], non-empty, hosts only: never a path or query string, which can hold a token. One host for a subscription; the egress allow-list hosts for a connector                                                                                                                                               |
| `categories`                                                   | text[], non-empty, each from the catalog                                                                                                                                                                                                                                                                    |
| `data_subjects`                                                | text[], non-empty: the catalog's data subjects for those categories when the version was written                                                                                                                                                                                                            |
| `purpose`                                                      | text, from the catalog; never free text from a caller                                                                                                                                                                                                                                                       |
| `receiver_keeps_copy`                                          | boolean not null; `true` for every flow kind today                                                                                                                                                                                                                                                          |
| `legal_basis`                                                  | nullable enum (Art. 6(1) a–f) + `legal_basis_note` text ≤ 500; set only by a tenant admin (R5)                                                                                                                                                                                                              |
| `transfer_country`, `transfer_safeguard`                       | nullable text ≤ 200; set only by a tenant admin (R5)                                                                                                                                                                                                                                                        |
| `admin_note`                                                   | nullable text ≤ 1000; set only by a tenant admin                                                                                                                                                                                                                                                            |
| `status`                                                       | `active` \| `retired`                                                                                                                                                                                                                                                                                       |
| `supersedes_id`                                                | nullable self-FK `(tenant_id, id)`: the version this one replaced                                                                                                                                                                                                                                           |
| `created_by`, `created_by_kind`                                | the actor whose change made this version, and `user` or `service`. A version that widens what is sent or to whom is always a tenant admin (`user`, V5); `service` (`service:<id>`) only for a service's own narrowing change (R4)                                                                           |
| `created_at`                                                   | timestamptz                                                                                                                                                                                                                                                                                                 |
| `retired_by`, `retired_by_kind`, `retired_at`, `retire_reason` | set together when the version ends; kind `user` or `service`, as for `created_by`. `retired_by` is listed in `USER_REFERENCE_COLUMNS_HANDLED` by hand, because the erasure guard's pattern does not match it. A user erasure may set `created_by` or `retired_by` to `[REDACTED]` and nothing else (R7, R8) |

A flow has at most one `active` version at a time, enforced by a partial unique index
`outbound_data_register_one_active` on `(tenant_id, flow_kind, flow_id) WHERE status = 'active'`. Versions
are never edited after they are written, except to retire them and to redact an erased admin's id (V2, R8). An `active` entry whose flow is
paused (subscription or service disabled) stays `active`, because held data is still sent on enable.

### Table `outbound_data_register_notices`

`-- analytics: excluded (notice markers for the register; no reporting use)`

One row per flow and category an admin was told about (R3): `id` (uuid pk), `tenant_id` (RLS), `flow_kind`,
`flow_id`, `category`, `notified_at`; unique on `(tenant_id, flow_kind, flow_id, category)`. It holds no user id.
The row is deleted in exactly three cases, each in the same transaction as the change: an admin's
"include" of that category writes the new version or the flow's first entry (R3), the flow's entry is
retired (R4), or a flow with no entry is deleted. Nothing
else deletes it, so a notice cannot be re-armed or its sending hidden; the purge removes the rest.

### Routes (internal API; person with the `admin` role)

| route                                                             | what                                                                                                               |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `GET /api/outbound-data-register`                                 | list; `?status=active\|retired\|all` (default `active`), `?flowKind=`                                              |
| `GET /api/outbound-data-register/:id`                             | one version and its chain (`supersedes_id`)                                                                        |
| `POST /api/outbound-data-register/:id/details`                    | set `legalBasis`, `legalBasisNote`, `transferCountry`, `transferSafeguard`, `adminNote`; writes a new version (R5) |
| `GET /api/outbound-data-register/export?format=csv\|json&status=` | the file (R6)                                                                                                      |
| `GET /api/outbound-data-register/notices`                         | the tenant's open "new data available" notices: flow, recipient, category, `notified_at` (R3)                      |
| `POST /api/outbound-data-register/notices/:noticeId/include`      | include the notice's category: writes the flow's new version, or its first entry, and deletes the notice (R3)      |

The admin-ui shows the register under the tenant's Settings, with the two export buttons, a mark on
any active entry with no legal basis recorded, and the open notices with an "include" button each.

## §R Requirements

R1: Personal data is sent only under a live entry that covers it.
✓ Before each delivery attempt of an event, and each write-back call, the sender checks that the flow
has an `active` entry whose `categories` include every category present in that payload. The check
runs at each attempt, not only when the event was stored.
✓ A payload value whose category the active entry does not cover is sent as null, and the flow's
connection health records "withheld: <category>" with a count. The rest of the event is sent in its
usual order (Q-2).
✓ A flow with no active entry sends no value of any category (all null), and the same is recorded.
✓ A test sends `work_item.assigned` to a subscription whose entry was retired between the store and
the attempt and finds `assigneeEmail: null` in the body and a health record.

R2: An admin action that starts a flow of personal data writes its entry in the same change.
✓ Creating or updating an admin subscription so that its event types carry a category writes an
`active` entry in the same transaction (event-subscriptions R2). If the entry cannot be written the
call fails and nothing is stored.
✓ A service's `PUT` of its own subscription never writes an entry. The admin's approve writes it, in
the same transaction as the status change (event-subscriptions R3). Until then the subscription is
`pending_approval` and holds its events, so no personal data is sent without an entry.
✓ Installing a connector, or changing an installation, so that its declared outbound fields carry a
category writes its entry in the same transaction; a failure stores nothing.
✓ Each written version records `created_by` and its kind (the admin who acted, or who approved a
service's request), `created_at`, the recipient name and hosts, the categories, their data subjects and
the catalog purpose, and `receiver_keeps_copy = true`.
✓ An event type or connector output whose payload schema carries a field with no catalog category
fails a contract test, so it cannot ship (V3).
✓ Two concurrent changes to one flow leave exactly one `active` version (the partial unique index in
§I); the losing change fails with
409 `REGISTER_CONFLICT` and stores nothing, and the caller retries.
✓ The register's migration writes no entry: no flow that sends a catalog category exists when it ships
(event subscriptions, #1237, and write-back connectors, #368 and contract T19, are not built). Each of
those builds writes its entries through R2 from its first release.

R3: A release that adds a category to an event type does not widen an existing flow by itself.
✓ When a release adds a category to an event type (the catalog's categories for an event type or
connector output grow) that an existing subscription already receives
(for example evidence URLs on `work_item.transitioned`), the existing entry does not change, and R1
withholds the new values for that subscription.
✓ The tenant's admins get one in-app notice per flow and added category, the first time a payload of
that flow carries a category its entry lacks: "new data available for <recipient>: <category>". A second
such payload adds no notice: the first notice writes an `outbound_data_register_notices` row, and a
notice is sent only where none exists. The admin's "include" writes a new version with the added category (R4)
and deletes that row in the same transaction; until then nothing of that category is sent.
✓ "Include" is `POST /api/outbound-data-register/notices/:noticeId/include`, from a person with the `admin` role
only: a non-admin, an API key (even with the admin scope) and a service key get 403, and another tenant's
notice id gets 404. It writes the new version with the notice's category added (R4), with the admin as
`created_by` (kind `user`, V5), and deletes the notice, in one transaction. A notice already consumed
gets 404; a concurrent change to the flow gets 409 `REGISTER_CONFLICT` and stores nothing. It audits as
`data_register.entry_written` (R7).
✓ A flow that has no entry, because its event types or outputs carried no category, gets the same
treatment when a release first adds one: R1 withholds the values (the flow has no active entry), one
notice per category is written, and "include" writes the flow's first entry (no `supersedes_id`) from
the flow's current recipient and hosts. Until then the flow sends no value of any category.
✓ A notice row is deleted only by that "include", by the retirement of the flow's entry (R4), or by the
deletion of a flow that has no entry. A test
shows each case deletes the row, that no other change does, and that after an "include" a later
release adding a further category notifies again for that category only.
✓ A new subscription made after the release lists every category of its event types from the start.

R4: A change to what is sent or to whom writes a new version; ending a flow retires its entry.
✓ A new version is written, and the previous one retired with reason `superseded`, when: a category
is added or removed (event types, connector outputs, R3 "include"); the endpoint host changes; the
recipient's name changes (a registered service or connector renamed); or an admin sets details (R5).
The new version points at the old one by `supersedes_id`. Both writes and the triggering change are one
transaction.
✓ An entry is retired, with a reason, when: the subscription or installation is deleted (`flow_deleted`;
the flow's delete succeeds, every version is kept with its `flow_id`, and the FK column is cleared by the
FK's own `ON DELETE SET NULL`);
its event types or outputs no longer carry any category (`no_personal_data`); the tenant is purged
(rows deleted, R7).
✓ Disabling a subscription, a connector installation or a registered service leaves the entry
`active`, because events held while disabled are sent on enable (C5).
✓ A URL change on a service's subscription returns it to `pending_approval` (event-subscriptions R3);
the entry is replaced only when the admin approves the new URL. Until then the old entry stays
`active` and the subscription sends nothing.
✓ A narrowing change a service makes to its own subscription (a `PUT` that removes
`work_item.assigned`, which keeps its status under event-subscriptions R3, or its own `DELETE`) writes
the new version or the retirement at once, with `service:<id>` and kind `service` as the actor: it
reduces what is sent, so it does not wait for an admin (Q-10). A widening change by a service still
waits for an admin's approval (R2).
✓ A release that removes a category from an event type writes no version by itself. The entry keeps
listing the category, which over-records and never under-records; the screen and the export mark it
"no longer sent", and the flow's next change (R4) drops it.
✓ No route deletes an entry, retires one directly, or edits a written version.

R5: Only a tenant admin adds what the controller alone knows.
✓ `POST …/:id/details` from a person with the `admin` role writes a new version with the given legal
basis, transfer country and safeguard, and note, and copies every other field. A non-admin gets 403;
an API key, even with the admin scope, and a service key get 403.
✓ The details are free text from an admin, length-capped, stored as given and rendered as text, never
as HTML.
✓ An entry with no legal basis is still valid and still lets data flow; the screen and the export mark
it "legal basis not recorded" (Q-1).
✓ The details carry over to the next version when a later change (R4) writes one.

R6: A tenant admin reads and exports the register.
✓ `GET /api/outbound-data-register` returns the tenant's active entries; `status=all` includes retired
versions. A non-admin gets 403; an API key or service key gets 403.
✓ `export?format=csv` returns `text/csv; charset=utf-8` with a BOM and one row per version: entry id,
flow kind, flow id, recipient name, recipient hosts, categories, purpose, data subjects, receiver keeps copy,
legal basis, legal basis note, transfer country, safeguard, note, status, created at, created by
(display name, or "erased user"), retired at, retire reason, supersedes. A cell that starts with `=`,
`+`, `-`, `@`, tab or carriage return is prefixed with `'`.
✓ `export?format=json` returns `{ data: [...] }` with the same fields, camelCase.
✓ Every export writes an `admin_audit_log` entry `export.requested` with resource
`outbound_data_register`, format, status filter and row count, never a row's values.
✓ An export of tenant A's register never contains a row of tenant B, under any filter.

R7: The table is tenant-isolated, purged and audited.
✓ RLS on `outbound_data_register_entries` with the standard `tenant_read` and `tenant_write` policies;
with no tenant context a read returns nothing.
✓ `app_user` has SELECT and INSERT, UPDATE only on the retire columns (`status`, `retired_by`,
`retired_by_kind`, `retired_at`, `retire_reason`) and on `created_by` (for erasure, R8), and no DELETE.
User erasure runs as `app_user` in `withTenantContext`, so it needs that UPDATE. An identity-guard
trigger, copied from `workflow_events_identity_guard` (migration 0147), lets `created_by` and
`retired_by` change on a written row only from a non-null value of kind `user` to `[REDACTED]` (the
`REDACTED` marker in `user-erasure.ts`); any other change to them, on an active or a retired row, is
refused. Setting `retired_by` when a version is retired is the one other write it allows. The FK columns are cleared only by the
FKs' own `ON DELETE SET NULL (column)` (Postgres 16), so `app_user` needs no UPDATE on them. An UPDATE of
a row already `retired` is refused, except that FK clearing and the redaction above: the rule compares the old and new row column
by column and allows a change only where `event_subscription_id` or `connector_installation_id` goes to
null, or `created_by` or `retired_by` goes to `[REDACTED]`, and every other column is unchanged. A test deletes a flow that has retired versions and finds the
delete succeeds, every version kept, and an ordinary UPDATE of a retired row still refused.
✓ `outbound_data_register_notices` has the same RLS; `app_user` has SELECT, INSERT and DELETE on it, the
DELETE used only in the three cases §I names (R3).
✓ Both tables are in `PURGED_TENANT_TABLES` and the purge deletes its rows in `withTenantPurgeContext`;
it deletes them before the flow rows they reference; the seed fixture has a row in each; the coverage
guard and the full-coverage test pass. A purge of
tenant A leaves tenant B's rows.
✓ A flow row of tenant B cannot be named by an entry of tenant A (composite FKs).
✓ Every version written and every retirement writes an `admin_audit_log` entry
(`data_register.entry_written`, `data_register.entry_retired`) naming the actor and its kind, the entry
id, the flow and the categories.
✓ The migration carries the analytics annotation in §I, and the analytics grant-set test is unchanged.

R8: Erasure and retention.
✓ A user erasure sets `created_by` and `retired_by` to `[REDACTED]` where they equal the user's id and their
kind is `user`, in the same way as other actor columns, through the UPDATE grant and identity guard of R7,
and on retired rows too; a `service:` id is never touched (ADR-012 S10).
Both columns are in `USER_REFERENCE_COLUMNS_HANDLED` (`retired_by` added by hand), and the user-column
guard passes.
✓ The register holds no data subject's value, so a user erasure removes no entry; a test erases an
assignee whose email went to a subscription and finds the entry unchanged.
✓ Retired versions are kept for the life of the tenant (Q-4); the retention sweep does not delete them.
✓ The erasure runbook (written with the build; `docs/runbooks/` has no general one today) says that
what a recipient listed in the register already holds cannot be recalled, and that the export lists
the recipients the controller must contact.

R9: The processing category in §6.1.
✓ The build adds to `docs/client-onboarding.md` §6.1 a processing category: "Delivery of tenant
users' work contact data (assignee e-mail; evidence links and references; notes written back) to
endpoints the controller's administrator installed. Recipients, purposes and data: the tenant's
outbound personal-data register (Settings, exportable)." The §6 register table's "What the platform
already records" cell for 6.1 names the register.
✓ The §6.4 transfer register row names the register's transfer fields as an input, for flows where an
admin recorded a country.

R10: A webhook or connector action that carries free text is a registered flow. Decided 2026-12-27
(owner, #1652). Outside T21: nothing here is built. Q-11 to Q-14 were decided the same day, as proposed.
✓ An automation `webhook` action, and a connector outbound action other than write-back, needs a
register entry when its body carries a mapped free-text field.
✓ The category is not guessed from tags: every mapped free-text field counts as `free_text_note`,
whether or not the field is tagged.
✓ A body that maps no free-text field needs no entry. `pii` and `financial` tagged fields stay redacted
as ADR-009 Decision 10 says; an entry does not lift that.
✓ As for every flow, only a tenant admin's action widens what is sent (V5), and no value of the category
leaves without an `active` entry covering it (V1).

## §V Invariants

- V1: No value of a catalog category leaves OpenWind for a tenant-installed endpoint without an
  `active` entry of that flow covering its category, checked at each attempt.
- V2: A written version is never edited, except that a user erasure redacts an admin's id in it;
  changes are new versions and retirements, and no route deletes an entry. Only a tenant purge removes rows.
- V3: Every personal-data field in an outbound payload schema maps to a catalog category, pinned by a
  contract test; a field with no category cannot ship.
- V4: The register never holds a data subject's value that was sent; it holds categories.
- V5: A version that widens what is sent or to whom (a new flow, an added category, a new host or
  recipient) is written only by a tenant admin's action or approval. A service's own narrowing change
  is recorded with the service as its actor. A service key never reads, approves or widens an entry.
  One exception (Q-14): at the upgrade that builds R10, the migration records the webhook actions that
  already send free text, marked "recorded at upgrade". It writes down a flow that exists and widens
  nothing.

## Abuse cases (STRIDE)

| threat                 | case                                                                                                | control                                                                                                                                 |
| ---------------------- | --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| spoofing               | a service key registers a subscription with `work_item.assigned` to receive emails without a record | the service's `PUT` writes no entry and stays `pending_approval`; only an admin's approve writes it (R2, V5)                            |
| tampering              | an admin deletes or edits an entry to hide a flow                                                   | no delete or edit route; details make a new version; the table refuses DELETE to `app_user` and an update of a retired row (R4, R7, V2) |
| tampering              | the entry is retired while events are queued, and they go out anyway                                | the check runs at each attempt (R1)                                                                                                     |
| repudiation            | who started or changed a flow                                                                       | `created_by` on each version, retire columns, and an audit entry per write (R2, R7)                                                     |
| information disclosure | a release adds evidence URLs to an event a subscription already receives                            | withheld until an admin includes the category (R3)                                                                                      |
| information disclosure | tenant A's admin reads tenant B's register                                                          | RLS, composite FKs, 404 for another tenant's id, isolation tests (R6, R7)                                                               |
| information disclosure | an admin-scope API key exports the register in bulk                                                 | a person with the admin role only (R5, R6, Q-6)                                                                                         |
| information disclosure | the endpoint URL's query string carries a token, shown in the register or export                    | host only (§I)                                                                                                                          |
| information disclosure | a CSV cell from a service name runs as a formula                                                    | formula triggers neutralised (R6)                                                                                                       |
| tampering              | XSS through a note or a service name                                                                | stored as text and rendered as text (R5)                                                                                                |
| denial of service      | many exports                                                                                        | the existing per-tenant rate limit of the internal API (ADR-013); one entry per flow, so the register is small                          |
| elevation of privilege | a non-admin learns which systems hold whose data                                                    | admin role only (R6)                                                                                                                    |

## Isolation tests

| test                           | asserts                                                                                                                                                                                                                                                       |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| list and export across tenants | tenant A's admin gets only A's rows, under every filter; B's entry id returns 404                                                                                                                                                                             |
| RLS without context            | a read with no tenant context returns no row                                                                                                                                                                                                                  |
| composite FKs                  | an entry of A naming B's subscription or installation is refused                                                                                                                                                                                              |
| grants                         | `app_user` cannot DELETE, cannot UPDATE a non-retire column, cannot UPDATE a retired row except the FK clearing and redaction; `created_by`/`retired_by` change only to `[REDACTED]` from a `user`-kind value; an erasure redacts an active and a retired row |
| purge                          | purging A deletes A's entries and leaves B's; the coverage guard and full-coverage test include the table                                                                                                                                                     |
| erasure                        | erasing an admin redacts `created_by` and `retired_by` of kind `user` in their own tenant only, and leaves a `service:` actor; the user-column guard includes both                                                                                            |
| service flow changes           | through the subscription routes: a service key's `PUT` adding `work_item.assigned` writes no entry; a service key cannot approve; its narrowing `PUT` and its `DELETE` write a `service`-kind version or retirement, only in its own tenant                   |
| one active version             | two concurrent changes to one flow leave one `active` version and a 409                                                                                                                                                                                       |
| notices                        | a second payload with the same missing category writes no second notice; tenant B's notice rows are not visible to A and survive A's purge; A's admin gets 404 including B's notice; "include" on a flow with no entry writes its first entry                 |
| data subjects                  | the CSV and JSON export show each version's data subjects, including the third-party wording for `free_text_note`                                                                                                                                             |
| analytics                      | `analytics_user` has no privilege on the table (grant-set test unchanged)                                                                                                                                                                                     |
| roles                          | a non-admin, an admin-scope API key and a service key get 403 on every route                                                                                                                                                                                  |

## Questions

| id   | question                                                                                                                                                                                                                               | proposed answer                                                                                                                                                                                                                                                                                                                                                                                                                                      | status                                                   |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Q-1  | Must a tenant admin record a legal basis before a flow may send personal data?                                                                                                                                                         | No. The legal basis is the controller's call and Art. 30(2) does not need it. Data flows; the screen and the export mark "legal basis not recorded" until an admin sets it (R5)                                                                                                                                                                                                                                                                      | **Decided 2026-12-26** (owner, PrabhuVijit): as proposed |
| Q-2  | A value whose category the active entry does not cover: send the event with it null, or hold the event?                                                                                                                                | Send with the value null and record it on connection health (R1). Holding would stop ordering for the rest of the item's events over a paperwork gap. The cost: the receiver cannot tell this null from an erasure's null (event-subscriptions R9); adding a reason to the envelope would be a contract change (C6), so v1 does not. Withheld values are lost: after an admin's later "include" (R3), events already sent with nulls are not re-sent | **Decided 2026-12-26** (owner, PrabhuVijit): as proposed |
| Q-3  | When a release adds a category to an event type an existing flow receives, include it automatically or wait for the admin?                                                                                                             | Wait for the admin (R3): the register records only flows an admin chose, as event-subscriptions R3 already does for a service                                                                                                                                                                                                                                                                                                                        | **Decided 2026-12-26** (owner, PrabhuVijit): as proposed |
| Q-4  | How long are retired versions kept?                                                                                                                                                                                                    | For the life of the tenant: they are small, hold no data subject's value, and show the controller where data went in the past (an Art. 15 question about past recipients). A purge deletes them                                                                                                                                                                                                                                                      | **Decided 2026-12-26** (owner, PrabhuVijit): as proposed |
| Q-5  | Does the processor (OpenWind) need its own cross-tenant view of the register for its Art. 30(2) record?                                                                                                                                | Not in v1. §6.1 records the processing category; the per-tenant register is the controller's. A platform view would be a cross-tenant read and needs its own design                                                                                                                                                                                                                                                                                  | **Decided 2026-12-26** (owner, PrabhuVijit): as proposed |
| Q-6  | May an API key with the admin scope read or export the register?                                                                                                                                                                       | No, a person with the admin role only, as the evidence flag (evidence-on-close Q-4)                                                                                                                                                                                                                                                                                                                                                                  | **Decided 2026-12-26** (owner, PrabhuVijit): as proposed |
| Q-7  | Are the automation `webhook` action and connector outbound actions other than write-back in scope? Their payloads redact `pii`/`financial` fields (ADR-009 Decision 10), but an untagged free-text field can still carry personal data | Out of scope for T21. #1652 decides whether such a webhook needs an entry, since an admin can map untagged free text into it                                                                                                                                                                                                                                                                                                                         | **Decided 2026-12-26** (owner, PrabhuVijit): as proposed |
| Q-8  | Does the inbound match outcome on `work_item.created` (contract R12: the service learns whether an email it sent matched) count as `work_contact_email` or its own category?                                                           | The same category: it is about the same email the service already sent                                                                                                                                                                                                                                                                                                                                                                               | **Decided 2026-12-26** (owner, PrabhuVijit): as proposed |
| Q-9  | Does the register need ADR text, or is C5 enough?                                                                                                                                                                                      | C5 decides the register exists. ADR-015 gains a short note that the register is the record of outbound recipients and that erasure does not reach a recipient's copy; placed by the owner in ADR-015's Decision section (2026-12-26)                                                                                                                                                                                                                 | **Decided 2026-12-26** (owner, PrabhuVijit): as proposed |
| Q-10 | Who records a narrowing change a service makes (removing `work_item.assigned` from its own subscription, or deleting it), when V5 allowed only admins? (PR #1628 review G-1)                                                           | The platform, at once, with `service:<id>` as the actor and a kind column (R4, V5 as amended): a removal reduces risk, so making it wait for an admin (the other option) would keep an entry that over-states the flow and add work for nothing. Widening stays admin-only                                                                                                                                                                           | **Decided 2026-12-26** (owner, PrabhuVijit): as proposed |
| Q-11 | What is a "free-text field" for R10?                                                                                                                                                                                                   | A field of type `text` or `long_text`, a comment or transition note, and any template that interpolates one of them. Choice, number, date and boolean fields are not free text                                                                                                                                                                                                                                                                       | **Decided 2026-12-27** (owner): as proposed              |
| Q-12 | Which flow does an entry belong to, for a webhook action?                                                                                                                                                                              | A third `flow_kind`, `automation_rule`, keyed by the rule, with the target host as the recipient host. A connector action reuses `connector`                                                                                                                                                                                                                                                                                                         | **Decided 2026-12-27** (owner): as proposed              |
| Q-13 | How does a webhook action get its entry, given a rule may be written by someone who is not a tenant admin?                                                                                                                             | Saving the rule writes the entry only for a tenant admin. For anyone else the value is withheld and the admins get the R3 notice, with "include"                                                                                                                                                                                                                                                                                                     | **Decided 2026-12-27** (owner): as proposed              |
| Q-14 | What happens to webhook actions that already send free text when this ships?                                                                                                                                                           | They keep sending, each gets an entry written by the migration marked "recorded at upgrade", and the admins are notified. Withholding would break working rules silently                                                                                                                                                                                                                                                                             | **Decided 2026-12-27** (owner): as proposed              |

## §T Tasks

| id  | task                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | phase | status  | depends  |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ------- | -------- |
| RG1 | Owner sign-off on Q-1 to Q-10 (done 2026-12-26, all as proposed); `/spec-review` (done 2026-12-25, blockers fixed); the ADR-015 note placed by the owner (2026-12-26)                                                                                                                                                                                                                                                                                                                                                                                                         | 0     | done    | —        |
| RG2 | Migration: both tables (no FK to `event_subscriptions` yet), the `outbound_data_register_one_active` partial unique index, `ON DELETE SET NULL (column)` FKs, RLS, grants, the retired-row rule (allows only the two FK columns to change to null, or an actor column to `[REDACTED]`, comparing the old and new row, so a flow delete with retired versions succeeds), the UPDATE grant on `created_by` and the identity-guard trigger copied from migration 0147, analytics annotations; purge list and order, seed fixture, user-column handling; isolation tests (R7, R8) | 1     | done    | RG1      |
| RG3 | Category catalog and the contract test over outbound payload schemas (V3, R2)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | 1     | partial | RG1      |
| RG4 | The register's write, version and retire operations, atomic with a caller's change, with the 409 on a concurrent change and audit; tested on a fixture flow (R2, R4)                                                                                                                                                                                                                                                                                                                                                                                                          | 1     | done    | RG2, RG3 |
| RG5 | The send-time coverage check, null-and-record, and the "new data available" notice (with its marker row) and the "include" operation, including a flow's first entry, tested on a fixture payload (R1, R3)                                                                                                                                                                                                                                                                                                                                                                    | 1     | partial | RG4      |
| RG6 | Read, details, export, notices and include routes; admin-ui screen; role and isolation tests (R3, R5, R6)                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | 1     | done    | RG2, RG5 |
| RG7 | `client-onboarding.md` §6.1 and §6.4 text; erasure runbook line (R8, R9)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | 1     | done    | RG4      |
| —   | Not T21: the event-subscriptions build (ES5, ES7; contract T7) adds the `event_subscription_id` FK, calls RG4 from create, update, approve and delete, and calls RG5 at each attempt. The write-back build (contract T19, #368) does the same for connector installations. The event-subscriptions spec's R9 already points at the RG3 catalog (done in #1618)                                                                                                                                                                                                                | —     | —       | RG4, RG5 |
| RG8 | R10: entries for webhook and connector actions that carry mapped free text, as Q-11 to Q-14 decide (#1652, #1805)                                                                                                                                                                                                                                                                                                                                                                                                                                                             | 2     | todo    | RG4, RG5 |

phase gate: all unit, integration and isolation tests pass before advancing to the next phase. The
build gets `/security-review` (#1599).

## §B Bugs / Backprop Log

| id  | what failed | root cause | promoted to §V? |
| --- | ----------- | ---------- | --------------- |

---

_spec is source of truth — update as decisions are made_
