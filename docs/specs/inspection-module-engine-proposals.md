# Inspection Module — engine proposals for the gaps

> Concrete designs for the engine changes that [inspection-module](inspection-module.md) needs, so they can be reviewed before the owner writes the ADRs. Inputs to ADRs, not ADRs.

status: review
created: 2026-12-22
updated: 2026-12-23

---

## How to read this

- Each proposal answers one decision of the main spec (D-numbers) and the gaps it closes (G-numbers).
- "Touch points" are files read on 2026-12-22. Nothing here is built. Sizes are relative (S, M, L), not estimates.
- Every proposal ends with the questions the reviewer is asked. ADRs and amendments are written by the owner (task T20).
- Not proposed because no engine change is needed in v1: G4/G5 (D3, re-pull and diff), G6 (D4, client checks first), G7 (D8, retry the whole file), G9 (range check stays with the client and supervisor), G14 (D14, the two times are read from `workflow_events`).

| proposal                                            | closes      | decision              | owner writes                 | size |
| --------------------------------------------------- | ----------- | --------------------- | ---------------------------- | ---- |
| P1 file metadata and evidence policy                | G1          | D1, D8, D16, D17, D19 | decision note, written below | M    |
| P2 subject-group schedule rules and unique guard    | G2, G3, G11 | D2, D13               | ADR-017 amendment            | L    |
| P3 locked column and every-row condition            | G8, G10     | D6                    | ADR-026 amendment            | M    |
| P4 solution packs for real tenants                  | G13         | D11                   | ADR-022 amendment            | M    |
| P5 worker scoping (later, before the mobile client) | G12, G15    | D10, D15              | ADR-006 amendment            | M    |
| P6 module catalog entry and skeleton                | —           | D9, D12               | ADR-020 catalogue row        | S    |

## P1 File metadata and evidence policy (G1; D1, D8, D16, D17, D19)

**Status: decision note.** The owner decided D1 and D8 on 2026-12-22 and D16, D17 and D19 on 2026-12-23. This section is the decision note that the files work (T19) follows. It is part of the spec and takes no ADR number, because it adds one column and one policy to the existing files module and changes no accepted decision. D19 is conditional: which erasure behaviour ships is decided by counsel's opinion (T21) before the first customer.

**Problem.** The `files` table has no metadata column; an attachment link is `{ fileId }`. "Photo for row 7, taken at 10:42 at this place, unaltered since" has nowhere to live. Capture details must be kept for later forensic audit, and their handling must be configurable.

**Proposal.**

- Migration `0185_files_metadata.sql`: `files.metadata jsonb NULL` with a size check (at most 2 KB; about 1 KB in practice, D1) and `files.sha256 text NULL`. `created_at` already records the receipt time. The migration carries its analytics annotation (excluded) and keeps the existing RLS.
- `metadata` is validated against a closed allow-list (unknown keys are refused): `rowId` (uuid), `capturedAt` (ISO time), `latitude`, `longitude`, `accuracyM`, `deviceModel`, `appVersion`, `captureSource` (`camera` or `gallery`), `clientSha256`.
- `POST /files` accepts an optional `metadata` form field (a JSON string). `saveUpload` computes the SHA-256 from the bytes it already holds and stores it.
- Evidence policy lives in the config of the files field (`entity_fields.config.evidencePolicy`): `location`, `capturedAt` (each `required`, `optional` or `off`), `device` (`optional` or `off`), `detailsVisibleTo` (roles; default `admin`, `agent`), and `maxBytes` (default 25 MB, at most 100 MB; it overrides the 10 MB image cap in `maxBytesForMime` for this field, D17). `source` and `quality` are instructions to the client and are not enforced by the server.
- Enforcement is at link time: when a file is linked to an inspection through the attachments route (which gains an optional `field` name), the file's metadata is checked against the field's policy; a missing required detail is refused with a typed error naming it.
- The attachment list returns `metadata`, `sha256`, the receipt time and `hashMatches` (client hash equals server hash). Roles outside `detailsVisibleTo` cannot download the original, because its embedded GPS position and device would defeat the setting (D16, decided (b)); they get `rowId` and `capturedAt` only. Serving them a stripped copy was considered and not chosen: it costs image processing and a second stored copy. In phase 1 every field worker holds `agent`, which is in the default `detailsVisibleTo`, so this does not hide a photo's position from other workers; it limits it to the roles the pack names. The stored original is never altered, so embedded details stay for forensic audit.
- Audit: linking writes an audit entry carrying the file id and `sha256`.

**Touch points.** `packages/db/migrations` (next number 0185) and `schema/platform.ts`; `packages/files/src/index.ts` (`saveUpload`); `apps/api/src/routes/files/initiate.ts` (the single-shot `POST /files` upload); `apps/api/src/routes/entities/create-attachment.ts` and `list-attachments.ts`; `packages/entity-engine/src/validation/schema-builder.ts` (the `file` and `files` cases, for the policy config); admin-ui attachment display.

**Tests.** metadata allow-list and size bound; required-detail refusal names the detail; role-based exposure; hash mismatch is reported; tenant isolation on `files` unchanged; a file without metadata still uploads for every other module.

**Risks.** Client-reported time and place are claims; a modified client can forge them (the spec says so). Worker location is personal data, and keeping it for forensic audit pulls against erasure. The owner chose a forensic class that overrides erasure (D19, (b)), on condition that counsel confirms a legal basis (T21) before the first customer; it also needs an ADR-015 amendment, which the owner writes. If counsel does not confirm, the fallback (a) applies: the file, its hash and its receipt time stay, and the personal keys in `metadata` (`latitude`, `longitude`, `accuracyM`, `deviceModel`) are cleared when the person is erased. Until T21 is answered, the engine work builds nothing that depends on which of the two applies. Embedded location in the original file is readable by anyone who may download it.

**Questions for the reviewer.** Is a JSON column on `files` acceptable, or should metadata sit in a side table? Do the `file` and `files` field values link photos through the attachments route or through the field value (to confirm in T19)? Is the 2 KB bound right? Is a per-field `maxBytes` the right way past the 10 MB image cap?

## P2 Subject-group schedule rules and the unique guard (G2, G3, G11; D2, D13)

**Problem.** A rule creates one record per fire. A site with 1,000 subjects needs 1,000 rules, each with its own copy of the checklist, and nothing stops two inspections for the same subject and cycle.

**Proposal.**

- Migration: `schedule_rules.target jsonb NULL`: `{ entityTypeId, filters, max }`. `filters` reuses the entity list's field-filter semantics; `max` is at most 500. A null `target` keeps today's behaviour exactly.
- Migration: `schedule_executions.target_instance_id uuid NULL` and `period_key text NULL` (rendered from the template, for example `{{isoWeek}}`), and a partial unique index on `(rule_id, target_instance_id, period_key)` where the target is not null. `period_key` is required whenever the target is set: a check constraint enforces it, and a rule is refused at save unless its template renders a key from known tokens only (unknown tokens stay literal, so a mistyped one would render the same text every cycle and the index would block every later cycle). Tests: an empty key, an unknown token, a direct insert without a key. This is the D13 guard: a retry, a catch-up or an edit of the rule's schedule mid-cycle cannot create a second inspection for the same (rule, subject, period). Keying on `scheduled_at` would not stop that last case.
- Fire path: `claimRule` is unchanged (once per due fire). `fireRule` evaluates `target` at fire time, pages through the members, and for each member renders the template and calls `createEntity`, writing one execution row per member in its own small transaction so one bad member does not roll back the others. A second attempt for a member that already has an execution row returns that record and counts as success.
- Template variables: `{{target.<field>}}` for scalar text fields of the member, plus period variables for the key (`{{isoWeek}}`, `{{month}}`), all inside the existing closed whitelist (no template engine, so no injection surface). Unknown tokens stay literal, as today.
- The checklist is authored once in `template.fields.checklist` and copied into each record (rows get server-assigned ids). Authoring in the UI later reuses the line-items builder (#1259); until then packs seed it.
- Assignment: all members of one rule share the rule's assignee or team. Per-site teams mean one rule per site group (a filter on `site`).
- Caps and failure: zero members records a `skipped` execution (`NO_TARGETS`); a deleted or moved member is skipped. Catch-up for fan-out rules covers the latest missed fire only (D18). Older missed fires are written as `skipped` executions (`MISSED`) and raise an alert, so a regulated cycle is never lost silently. Catching up every missed fire stays off: 24 missed fires of 500 members is 12,000 records in one tick.

**Touch points.** `packages/db/schema/schedule*.ts` and a migration; `apps/worker/src/schedule-tick-worker.ts` (`fireRule`, around lines 340 to 460); `packages/scheduler/src/template.ts` (whitelist, schema) and `cross-tenant-refs.ts` (the target entity type must belong to the tenant); `apps/api/src/routes/admin/schedule-rules.ts`; admin-ui schedule rule form (minimum: show and edit the target as JSON).

**Tests.** one record per member per fire; retry creates none; catch-up covers the latest missed fire only and older ones are recorded as `MISSED` and alerted; an edit to the schedule mid-cycle makes no second record; cross-tenant target refused; a failing member does not stop the others; zero members; template tokens limited to the whitelist; isolation suite for the new columns.

**Risks.** Fire time grows with members: a per-tick budget is needed. The target set is evaluated at fire time, so edits to subjects take effect on the next fire (document it). The existing `schedule_executions (rule_id, scheduled_at)` index is non-unique today, so the guard is new behaviour, not a tightening.

**Questions for the reviewer.** Is a JSON `target` acceptable, or should it be a table? Per-member transactions or one per fire? Right cap and tick budget? Is catching up the latest fire only, with older ones recorded and alerted, acceptable?

## P3 Locked column and every-row condition (G8, G10; D6)

**Problem.** A worker with write access could change a checklist row's `item` or `expected_max`, and nothing requires every row to be answered before submit. Planned for before the mobile client ships.

**Proposal.**

- Locked column: a new column property `locked: true` (added to the allowed property set in `packages/line-items/src/config.ts`). Meaning: once a row exists, a locked cell cannot change except by an `admin`. Locked columns may be set when the row is created (by a template or the system). A write that changes one is refused with a typed error naming the row and column.
- The check needs the previous rows and the actor's roles, which `validateRows(config, rows)` does not have today. Add a separate `checkLockedChanges(config, previousRows, nextRows, roles)` and call it from the entity-engine write path (`packages/entity-engine/src/line-items-field.ts`, around line 232), where the previous value and revision are already read.
- Every-row condition: new transition condition operators `every_row` and `some_row`: `{ op, field, column, test: { op, value } }` with `test.op` one of `eq`, `neq`, `in`, `not_empty`. `every_row` is false for an empty table (no vacuous pass); an optional `minRows` is allowed. The evaluator reads the stored rows array.
- Transitions and automation rules evaluate with the same `evaluateConditionTree`, but each has its own write-time schema with its own copy of the operator list (`condition-schema.ts` and `automation-rules/schemas.ts`). The operators are added to the evaluator and the transition schema. Whether automation rules also get them is a choice: it means a second schema edit.

**Touch points.** `packages/line-items/src/config.ts`, `rows.ts`; `packages/entity-engine/src/line-items-field.ts`; `packages/workflow-engine/src/types.ts`, `condition-evaluator.ts`; `apps/api/src/routes/workflows/transitions/condition-schema.ts` (the operator list and its compile-time drift guards); `apps/api/src/routes/automation-rules/schemas.ts` only if automation rules get the operators; admin-ui transition editor labels in all 11 locales (`apps/admin-ui/src/locales`).

**Tests.** locked cell change refused for an agent and allowed for an admin; template-created rows may set locked cells; `every_row` with all, some and no rows answered, and with an empty table; schema drift guard; automation rules reject the new operators unless their schema is extended.

**Risks.** This reopens the accepted ADR-026 contract (column properties) and the transition condition contract; both are additive. The range check (G9) is deliberately not included.

**Questions for the reviewer.** Is "locked" better as a column property or a field-level role rule? Should `every_row` stay out of automation rules, whose schema is separate? Any objection to no vacuous pass?

## P4 Solution packs for real tenants (G13; D11)

**Problem.** Demo packs apply only to sandbox tenants and are built for demos. Railway and telecom content must reach real tenants repeatably.

**What demo-pack apply does today.** It refuses any tenant that is not a sandbox (`apps/worker/src/demo-pack/apply.ts`, around line 102), prepends a guard to every config SQL file so it cannot run elsewhere, acts as the system actor, marks the outbox rows it writes as delivered so no automation or notification fires, and expects a reset first ("tenant already has N record(s) of the pack's types").

**Proposal.** `pack.json` gains `mode: "demo" | "solution"` (default `demo`, so nothing existing changes).

|               | demo                           | solution                                                                                          |
| ------------- | ------------------------------ | ------------------------------------------------------------------------------------------------- |
| tenant        | sandbox only                   | non-sandbox only, named explicitly                                                                |
| content       | config, demo records, personas | config only (entity types, workflows, rules, schedule rules, views); no demo records or personas  |
| wipe or reset | yes                            | never                                                                                             |
| apply         | idempotent after reset         | additive and idempotent; a version row per tenant and pack                                        |
| automations   | suppressed                     | live                                                                                              |
| who applies   | platform admin                 | platform admin or CLI, with an audit entry (who, pack, version, tenant)                           |
| lint          | trusted SQL rules              | the same rules (no role or session change, no `DO` block, no grants, no `COPY`)                   |
| guard         | `app_user` and sandbox check   | the same `current_user = 'app_user'` and `app.tenant_id` check; only the sandbox check is dropped |

A `tenant_pack_versions` table (by analogy with `tenant_module_versions`, migration 0182) records what is applied, so a re-apply is a no-op and an upgrade is additive only, like module upgrades. Pack SQL stays trusted code reviewed like a seed, in a private repository, applied only by platform staff, never by tenant admins.

**Touch points.** `apps/worker/src/demo-pack/apply.ts`, `apply-config.ts`, the validator, `apps/api/src/routes/platform-admin/demo-packs.ts` and a new route or CLI; a migration; ADR-022 (the sandbox trust model).

**Tests.** a solution pack refuses a sandbox; a demo pack still refuses a real tenant; re-apply is a no-op; no records are written; the same lint rejects a dangerous file; the audit entry exists; isolation for the new table.

**Risks.** This widens ADR-022's trust model from sandboxes to real tenants; the platform-admin boundary and the lint are the controls, so both need the owner's explicit sign-off. Additive-only means a content fix needs a new version, not an edit in place.

**Questions for the reviewer.** Is `mode` the right switch, or should solution packs be a separate loader? Is a version table needed, or can the existing module-version mechanism carry it? Is the lint sufficient for production tenants?

## P5 Worker scoping (G12; D10) — later, before the mobile client ships

**Problem.** `agent` is privileged: it lists every record and may filter by anyone. The `user` role is scoped but cannot edit a record it did not create, even as the assignee. Phase 1 accepts `agent`.

**Proposal.** Two additive workflow settings:

- `restrict_agents` (default false): for that workflow, `agent` is treated like a non-privileged user for listing, reading, attachments and files.
- `assignee_editable_fields` (default empty): for that workflow, the plain assignee may edit the named fields. This reverses, only for flagged workflows, the deliberate rule in the comment of `apps/api/src/routes/entities/update.ts` (the plain assignee is excluded). That comment cites `docs/specs/due-date.md`, which is not in the repository, so the rule's written source needs confirming.

- `actor_is_assignee` (D15): a transition condition beside `actor_is_creator`, so "only the assignee, or an admin, can start and submit" can be configured. `ActorContext` gains the instance's assignee, which the engine already holds; like the other actor rules it fails closed when the context is missing and cannot sit under `not`.

A single helper replaces the inline `roles.includes("agent")` checks. 21 route files carry that check today (list, update, update-severity, the access routes, files status and download, reporting guest-token, and others), so the work is finding and testing every one.

**Touch points.** `apps/api/src/routes/entities/list.ts`, `get.ts` (via `hasEntityAccess`), `update.ts`, `create-attachment.ts`, `apps/api/src/routes/files/status.ts` and `download.ts`; the `workflows` table and its admin route; ADR-006.

**Tests.** the isolation suite across every route above for a flagged and an unflagged workflow; the assignee can edit only the named fields; ADR-006's accepted limitation (transition guards ignore `__accessUsers`) is stated again.

**Risks.** Missing one route leaks records, so the isolation tests must enumerate routes. It changes an earlier owner decision (the assignee exclusion), narrowly.

**Questions for the reviewer.** Is a per-workflow flag the right level? Is there a route the grep misses? Is reversing the assignee exclusion per workflow acceptable, and where is that rule written down now?

## P6 Module catalog entry and skeleton (D9, D12)

- `packages/db/src/module-catalog.ts`: a new entry, `slug: "inspection"`, `category: "optional"`, `minPlan: "standard"`, `isSystem: false`, `version: "0.0.1"`, with name and description. `module-catalog.test.ts` pins the optional list to `["tender", "vendor-approval"]` and must be updated.
- Skeleton by analogy with `modules/vendor-approval`: `README.md`, `package.json` (`@modules/inspection`), `tsconfig.json`, `src/index.ts` (the one-line stub) and `seed/001_entity_types.sql` to `004_view_configs.sql`, using the `{TENANT_ID}`, `{MODULE_ID}` and `{WORKFLOW_NAME}` placeholders. Two entity types: `inspection_subject` (no workflow) and `inspection` (the workflow). `{WORKFLOW_NAME}` attaches to `inspection` only.
- The ADR-020 catalogue row (class coordination-native) is the owner's.

**Question for the reviewer.** Does a module with one workflow-less entity type install cleanly through `ModuleService.installModule`, and does the install route's "installing admin owns the seeded workflow" still hold?

---

_proposals are input to ADRs — update as the reviewer and the owner decide_
