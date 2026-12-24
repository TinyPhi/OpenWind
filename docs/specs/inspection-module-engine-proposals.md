# Inspection Review — engine proposals for the generic gaps

> Designs for the engine changes that [inspection-module](inspection-module.md) touches, so they can be reviewed before the owner writes the ADRs. Inputs to ADRs, not ADRs. After the line decision of 2026-12-24 only three proposals remain; the other three were for the capture side and are not built in OpenWind.

status: review
created: 2026-12-22
updated: 2026-12-24

---

## How to read this

- Each proposal answers a gap of the main spec (G-numbers) and the issue that tracks it.
- "Touch points" are files read on 2026-12-22 (P5: re-counted on 2026-12-24). Nothing here is built. Sizes are relative (S, M, L), not estimates.
- Every proposal ends with the questions the reviewer is asked. ADRs and amendments are written by the owner.
- G14 (enforced read-only fields and stamped times, #1515) has no design here: its issue lists the two options.
- The review pack itself needs none of these; they are generic and are built either way (the line decision).

| proposal                                     | closes   | issue        | owner writes          | size |
| -------------------------------------------- | -------- | ------------ | --------------------- | ---- |
| P4 solution packs for real tenants           | G13      | #1474        | ADR-022 amendment     | M    |
| P5 worker scoping and the assignee condition | G12, G15 | #1514, #1516 | ADR-006 amendment     | M    |
| P6 module catalog entry and skeleton         | —        | —            | ADR-020 catalogue row | S    |

## Not proposed any more

P1 (file metadata and evidence policy), P2 (subject-group schedule rules and the unique guard) and P3 (a locked column and an every-row condition) were designs for capture inside OpenWind. Under the line decision the capture product owns them. P2 and P3 had been drafted as ADR amendments, and those were withdrawn in #1478. The text is in git history (#1442). They return only if a customer with no source system, or a second pack, needs them (inspection-module, Q-3).

## P4 Solution packs for real tenants (G13; #1474)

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

## P5 Worker scoping and the assignee condition (G12, G15; #1514, #1516)

**Problem.** `agent` is privileged: it lists every record and may filter by anyone. The `user` role is scoped but cannot edit a record it did not create, even as the assignee. The review pack does not need this, because it has no worker in OpenWind; any workflow with field workers does.

**Proposal.** Two additive workflow settings:

- `restrict_agents` (default false): for that workflow, `agent` is treated like a non-privileged user for listing, reading, attachments and files.
- `assignee_editable_fields` (default empty): for that workflow, the plain assignee may edit the named fields. This reverses, only for flagged workflows, the deliberate rule in the comment of `apps/api/src/routes/entities/update.ts` (the plain assignee is excluded). That rule is written in `docs/specs/due-date.md`, section V, so a change here updates that spec too.

- `actor_is_assignee` (#1516, built 2026-12-25): a transition condition beside `actor_is_creator`, so "only the assignee can start and submit" can be configured. `ActorContext` gains the instance's assignee, which the engine already holds; like the other actor rules it fails closed when the context is missing and cannot sit under `not`. The role list and the conditions are both required, so "or an admin" is a second transition between the same states with role `admin` and no assignee rule, not a role listed on the first.

A single helper replaces the inline `roles.includes("agent")` checks. 22 route files carry that check today (re-counted 2026-12-24) (list, update, update-severity, the access routes, files status and download, reporting guest-token, and others), so the work is finding and testing every one.

**Touch points.** `apps/api/src/routes/entities/list.ts`, `get.ts` (via `hasEntityAccess`), `update.ts`, `create-attachment.ts`, `apps/api/src/routes/files/status.ts` and `download.ts`; the `workflows` table and its admin route; ADR-006.

**Tests.** the isolation suite across every route above for a flagged and an unflagged workflow; the assignee can edit only the named fields; ADR-006's accepted limitation (transition guards ignore `__accessUsers`) is stated again.

**Risks.** Missing one route leaks records, so the isolation tests must enumerate routes. It changes an earlier owner decision (the assignee exclusion), narrowly.

**Questions for the reviewer.** Is a per-workflow flag the right level? Is there a route the grep misses? Is reversing the assignee exclusion per workflow acceptable, and where is that rule written down now?

## P6 Module catalog entry and skeleton

- `packages/db/src/module-catalog.ts`: a new entry, `slug: "inspection"`, `category: "optional"`, `minPlan: "standard"`, `isSystem: false`, `version: "0.0.1"`, with name and description. `module-catalog.test.ts` pins the optional list to `["tender", "vendor-approval"]` and must be updated.
- Skeleton by analogy with `modules/vendor-approval`: `README.md`, `package.json` (`@modules/inspection`), `tsconfig.json`, `src/index.ts` (the one-line stub) and `seed/001_entity_types.sql` to `004_view_configs.sql`, using the `{TENANT_ID}`, `{MODULE_ID}` and `{WORKFLOW_NAME}` placeholders. One entity type, `inspection`, which carries the workflow.
- The ADR-020 catalogue row (class coordination-native) and the wording of Amendment 1's inspection row are the owner's (inspection-module, T11).

**Question for the reviewer.** Does the install route's "installing admin owns the seeded workflow" still hold for this module, as it does for vendor-approval?

---

_proposals are input to ADRs — update as the reviewer and the owner decide_
