# Demo Packs

> Declarative, re-appliable vertical packs for sandbox tenants — config + realistic data + personas + demo script. For platform admin running prospect demos.

status: in-progress
created: 2026-12-08
updated: 2026-12-15

Status and run order: [demo-packs-tasks](demo-packs-tasks.md) ("Where this stands" and "Documents and run order"). The §T table below is the source of truth for task status.

Related: [multi-org-sandbox](multi-org-sandbox.md), ADR-003 (field validation), ADR-004 (config-first), ADR-005 (core/optional), ADR-006 (workflow guards), ADR-016 (on-call), ADR-017 (scheduler), ADR-020 (module ownership, Proposed), ADR-022 (sandboxing).

---

## §G Goal

- Platform admin picks a pack when creating a sandbox → tenant arrives configured + populated for one vertical, demo-ready, no hand setup.
- Sandbox reset re-applies the tenant's pack → demo restored exactly, before every meeting.
- Same pack + version → same visible state (ids and relative dates aside). Rehearsal = reality.
- Packs run on owner's laptop (docker compose) first. Hosted demo instance only after prospect feedback.
- Engine gaps closed for the first vertical: **rollup field** (count/sum over related records) so set contents, used-items billing and per-case totals are computed, not typed.
- First pack: consignment-kit distribution (working name, see N1). Second: multi-site housekeeping, luxury residential first (malls later). Housekeeping needs zero engine change.
- High-stakes second pack: demo path is verified by script, not by eye.

## §C Constraints

| constraint     | value                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| stack          | Hono API, Drizzle+Postgres RLS, BullMQ worker, Zitadel, Refine admin-ui. No new service.                                                                                                                                                                                                                                                                                                                                                            |
| config-first   | ADR-004. Packs + module = SQL + JSON only. Zero TypeScript in `modules/`. Engine features live in `packages/*`.                                                                                                                                                                                                                                                                                                                                     |
| pack home (v1) | gitignored `demo-packs/` at repo root, which is a clone of a **private** repository (the packs are sales material and this repository is public). Later a generic sample may be promoted to this repo (module seed + `demo/` data beside it). Promotion = own task, after ADR-020 accepted.                                                                                                                                                         |
| pack content   | no real people, no real patients, no customer names, no real phone/email. Names/sites synthetic. Tracked specs name verticals only.                                                                                                                                                                                                                                                                                                                 |
| auth           | only `platform_admin` picks a pack (sandbox lifecycle, ADR-022). Pack never widens platform_admin read access: R2 of multi-org-sandbox holds.                                                                                                                                                                                                                                                                                                       |
| safety         | pack-written records never fire outbound or automations: system actor + outbox rows marked delivered (existing sandbox-seed pattern).                                                                                                                                                                                                                                                                                                               |
| runtime        | laptop: docker compose, worker running. Demo must not depend on network egress.                                                                                                                                                                                                                                                                                                                                                                     |
| determinism    | seeded RNG per pack. Dates relative to apply time (`-14d`, `+2h`).                                                                                                                                                                                                                                                                                                                                                                                  |
| child tickets  | not used for kit items — per-workflow child cap (tender spec: 10) is too low. Items = related records.                                                                                                                                                                                                                                                                                                                                              |
| gate           | rollup field = entity-engine contract change → human-written ADR before code (CLAUDE.md). Pack selection on `tenants` = schema + DTO change → human ADR-022 amendment.                                                                                                                                                                                                                                                                              |
| out of scope   | general mobile redesign (only demo-path screens, R16) · offline/push/installable app · mall variant in v1 · hosted demo instance · GST e-invoicing · WhatsApp/SMS/voice escalation (#570) · rate-cap / margin portfolio dashboards · reseller / delegated admin · physio pack · pack authoring UI · pack marketplace · stored/materialized rollups · multi-hop rollups · in-place pack upgrade of a live sandbox (reset only) · Superset dashboards |

## §I Interfaces

```
demo-packs/<pack-id>/
  pack.json     { id, version, title, vertical, coreModules[], optionalModules[], personas[], rngSeed }
  config/*.sql  tenant config seed — same placeholder contract as modules/*/seed ({TENANT_ID} {MODULE_ID} {WORKFLOW_NAME}), idempotent
  data/*.json   data plan
  verify.json    optional demo path replayed by demo:verify (raise a record, then steps as persona roles, each expected ok or forbidden)
  DEMO.md       walkthrough: 3 moments, rehearsal checklist, do-not-show list
```

Data plan sections (all keyed, refs resolve by key):

```
entities[]   { key, type, fields{}, refs{field:key}, path[state…], created:"-14d", due:"+3d", assignee:"persona:<id>"|"auto", count?, gen? }
teams[] services[] onCallSchedules[]   (ADR-016 primitives)
scheduleRules[]                        (ADR-017, incl. next-fire anchoring)
automationRules[]
personas[]   { id, label, role: admin|agent|user, team? }
attachments[]  optional synthetic files via @platform/files   (open: N6)
```

Platform-admin API (extends multi-org-sandbox §I):

```
GET  /platform-admin/demo-packs                    -> [{ id, version, title, vertical }]   (read from pack dir)
POST /platform-admin/sandboxes                     -> payload adds { pack?: { id } }. pack present => modules derived from pack; also sending `modules` = 400
POST /platform-admin/sandboxes/:tenantId/reset     -> re-applies recorded pack at current on-disk version; records new version
GET  /platform-admin/sandboxes[/:tenantId]         -> view adds pack: { id, version } | null  (DTO allow-list widening, tenant metadata only)
GET  /platform-admin/sandboxes/:jobId/handover     -> adds persona label per account
```

Env: `DEMO_PACKS_DIR` via `@platform/config` (never raw `process.env`). Compose bind-mount via gitignored `docker-compose.override.yml`.

Rollup field (entity-engine):

```
field_type: "rollup"
config: { relatedType, via, aggregate: count|sum|min|max, field?, where?: [{field, op, value}], states?: string[] }
  via   = entity_ref field on relatedType that points back at this record
  field = number/currency/formula field on relatedType (required for sum/min/max)
computed on read, never stored (same lifecycle as lookup/formula)
```

Key entities (consignment-kit module, working names):

| entity         | purpose                                     | key fields                                                                                                |
| -------------- | ------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Party          | surgeon / hospital / manufacturer directory | kind, name, city, preferred models, dues                                                                  |
| Kit Model      | a system/brand definition                   | name, manufacturer→Party, origin import\|local, expected_item_count = rollup(Kit Model Item.expected_qty) |
| Kit Model Item | one line of a model                         | model→Kit Model, code, description, expected_qty, unit_price, rate_controlled                             |
| Kit            | physical kit instance                       | kit_no, model→Kit Model, custodian, location→Party\|stockroom, due_back, state                            |
| Case           | one surgery / use event                     | kit→Kit, hospital→Party, surgeon→Party, case_sheet(files), items_used = rollup, total = rollup, state     |
| Case Item      | one used item                               | case→Case, model_item→Kit Model Item, qty_used, lot, sticker(file), line_amount = formula qty×price       |
| Invoice        | existing invoicing module                   | draft per case, amount snapshot                                                                           |

Different models → different item lists and counts, set by tenant admin in-product. No code, no template change.

## §R Requirements

R1: A pack is a self-describing, validated directory.
✓ `pnpm demo:validate <pack>` fails with file + path of every schema error (bad ref key, unknown type/field/state, unknown persona, duplicate key).
✓ schema checks need no running stack; DB-dependent checks (type/field/state exist) run against the pack's own config SQL applied to a scratch tenant.
✓ a pack containing a customer name or an email-looking string is rejected by the validator's content lint.
✓ pack config SQL is trusted code, written and reviewed like a module seed; the validator's lint refuses a role or session change, `set_config(`, a `DO` block, a schema change, a grant, `COPY` or a server-file read as a mistake-catcher, not as a sandbox.
✓ whatever the lint misses, apply fails and rolls the config SQL back if it left the tenant setting or the database role changed, and writes no record if the tenant stopped being a sandbox since the first check.
✓ a pack whose `config/` or `data/` directory (or any file) resolves outside the pack through a symbolic link is rejected.
✓ a pack automation rule with a `webhook` action is rejected (a demo must not call out on its own).

R2: Applying a pack is deterministic and uses real engine paths.
✓ every record created through createEntity; every state reached through executeTransition (never a raw state write), actor = system.
✓ same pack+version applied to two fresh tenants → same entity counts per type per state, same titles/refs graph.
✓ dates are relative to apply time: due/created offsets hold within 1 minute of requested.
✓ outbox rows from apply are marked delivered; no notification, webhook or automation fires from seeded data.
✓ a failure midway records the step reached and the key that failed; reset retries from scratch.

R3: The data plan covers more than entities.
✓ entities with `entity_ref` links resolve by key (the gap in the current sandbox seed).
✓ teams, services, on-call schedules, schedule rules, automation rules are created from the plan.
✓ `assignee: persona:<id>` resolves to that persona's account; `auto` spreads over seeded accounts.
✓ history: records spread across states and across the last N days (pack-defined), including overdue and SLA-breached ones where the plan says so.

R4: Personas get the roles the demo needs.
✓ a persona can carry `agent`; provisioning authorizes that account as `agent` (today: admin + user only).
✓ handover lists persona label, username, email, role.
✓ a persona with role `user` cannot make a transition gated to admin/agent (negative test) — pack configs set `allowed_roles` deliberately, never by accident.

R5: createSandbox and reset take a pack.
✓ create with `pack` provisions org + accounts + module install + pack apply as one tracked job; progress shows a pack-apply step.
✓ create with `pack` and `modules` → 400.
✓ unknown pack id → 404 before any Zitadel call.
✓ reset re-applies the recorded pack; a sandbox with no pack resets exactly as today.
✓ pack edited on disk then reset → new content applied, new version recorded.
✓ view exposes `pack` id+version only; platform_admin still sees no business data.

R6: **Superseded 2026-12-08** by [line-items-field](line-items-field.md) (owner chose S2). Kept for history: rollup field computes across related records.
✓ count, sum, min, max over related records via an entity_ref, optional `where` and `states` filter.
✓ soft-deleted related records excluded; related records of other tenants never counted.
✓ `field` may be a formula on the related type (line_amount = qty×price) and is summed resolved.
✓ a formula can reference a rollup; a lookup can read the referenced record's rollup.
✓ list of 100 parents costs a fixed number of queries per rollup field (no N+1).
✓ more than the cap of related records (default 1000) → typed error `ROLLUP_LIMIT_EXCEEDED`, never a silent wrong number.
✓ rollup is read-only: a write attempt → validation error; the admin-ui field builder offers it with the config above.
✓ rollup value changes the moment a related record changes (computed, not cached past the engine's schema cache rules).

R7: Kit models are tenant-configurable.
✓ admin adds a Kit Model, adds/edits Kit Model Items with qty and price → expected_item_count updates with no deploy.
✓ two models with different item counts coexist; each Kit shows its model's count.
✓ editing a model's items after kits exist never rewrites past Case Items (history stable).

R8: Case flow bills used items only.
✓ case states cover: called → kit dispatched → in surgery → items counted → kit returned → billed → closed (final names settled at spec-review).
✓ Case Items record used qty with lot number and a sticker/case-sheet attachment.
✓ Case total = sum of Case Item line amounts for that case; items not used contribute nothing.
✓ moving to billed creates a draft Invoice whose amount equals the case total at that moment (snapshot); later item edits do not change it.
✓ kit return check: expected items − used − returned shown on the case; non-zero is visible as a discrepancy.

R9: Readiness and custody are visible.
✓ board shows kits by state (ready / out / due back / counting / quarantine) with counts.
✓ every kit shows custodian, location, due_back; overdue kits are flagged.
✓ kit transitions leave a who/when trail in the audit log.

R10: Dispatch reaches a person, with escalation.
✓ an emergency case routes to the on-call runner for the shift (ADR-016) and appears in-app.
✓ unacknowledged within the pack's window → escalates to the backup.
✓ no SMS/WhatsApp/voice is claimed; DEMO.md says in-app/email only.

R11: Consignment-kit pack content is believable.
✓ ≥3 kit models across different systems, ≥1 import and ≥1 local, item counts differing (e.g. 12 / 40 / 90).
✓ ≥12 kits, ≥5 hospitals, ≥8 surgeons, ≥3 manufacturers, ~60 days of cases across all states, ≥2 overdue kits, ≥1 quarantined (damaged) kit, ≥1 billed-unpaid.
✓ personas: owner (admin), kit runner (agent, on-call), counter/billing (agent), read-only viewer (user).
✓ DEMO.md: 3 moments (emergency call → set out; count used → bill; readiness board overview) + do-not-show list (rate/margin portfolio, GST, WhatsApp).

R12: Housekeeping pack (v1 = luxury residential) is believable and complete. Buyer pains it must answer: manual operations, paper-register upkeep, slow ticket raising. Buyers: owner + ops head. They will also look for their teams' pains.
✓ v1 content = residential projects only: ≥2 projects, each with towers/blocks, clubhouse/amenities, lobbies, lifts, basements, gardens, plus resident unit requests. Teams/services per project. Mall site type = follow-up add-on (N12), data plan structured so adding it changes no existing key.
✓ the paper register is replaced, visibly: recurring rounds (per area, per shift) are schedule rules that create tickets; completion per project/day/shift is visible without any typed tally.
✓ raising a request is as quick as the product allows and the demo says so: the create form asks for a title, a due date and a remark (severity starts at Medium, assignee optional), with an optional photo — under a minute from a phone, not seconds. The shortcut (printed code opening a pre-filled form) is N9 and is not promised. (Corrected 2026-12-08 after the phone audit; this line first claimed "title only".)
✓ ~60 days of history: completed, overdue and escalated tickets in realistic proportions; named assignees per shift; a handful of repeat-offender areas so trends are worth discussing.
✓ on-call escalation per project; severity visible; audit trail on a ticket shows who did what and when (the "register" the auditor wants).
✓ every persona has a reason to log in (team pains covered):
owner (admin) — all projects at a glance, overdue + escalated, trend over 60 days.
ops head (admin) — per-project and per-supervisor view, reassign, SLA breaches.
project manager (agent) — own project queue, escalations, resident complaints.
housekeeping supervisor (agent) — today's rounds for the shift, who is late, assign/reassign.
housekeeping staff (user) — "my work today" list, mark done with photo, on a phone.
maintenance technician (user) — requests routed to them, status updates.
resident / client representative (user) — raise a request, see its status.
✓ DEMO.md: 3 moments (register → live rounds; raise a request on a phone and watch it route; owner/ops-head overview with an escalated breach) + rehearsal checklist + do-not-show list.
✓ works on core modules + pack config only. No engine change. Checklist-item rounds with completion % are deferred until the rollup lands (N10).

R13: The demo path is verified by script.
✓ `pnpm demo:verify <tenantId>` runs the DEMO.md path through the API as each persona and asserts every step (create, transition, escalation, bill, totals).
✓ failure prints step + expected + got.
✓ verify passes immediately after create AND immediately after reset.
✓ verify never leaves the demo tenant dirty: it runs on a clone sandbox or restores via reset.

R14: Time-based demo moments are controllable.
✓ a recurring-round "moment" can be shown without waiting for a natural tick (mechanism = open N4).
✓ schedule rules anchored by the pack have `next_fire_at` set deterministically at apply time.
✓ no demo moment depends on wall-clock hour.

R15: Isolation holds.
✓ two sandboxes with different packs: no entity, team, file or rule of one is readable from the other.
✓ platform_admin role has no grant on any pack-written business table.
✓ pack apply writes only to its target tenant (cross-tenant ref check on every ref).

R16: The demo path works on a phone (scoped to the screens each pack's DEMO.md uses; not a general mobile redesign).
✓ at 390×844, the screens on the path — login, create request, my requests / my work today, request detail, mark-done with photo — show no horizontal page scroll and no clipped primary action.
✓ primary actions are tappable: ≥44px hit area. Status 2026-12-08: done for the request path by a touch-only stylesheet block (header, board toolbar, create form, request detail); the small avatar and refresh icons keep their look and gain a larger invisible hit area. Not checked: that nothing sits under the on-screen keyboard (needs a real phone).
✓ the photo control on the create and detail screens is reachable on a phone. Status 2026-12-08: it is a plain file picker (no type hint, no camera shortcut); iOS offers "Take Photo" from it, Android may not. Not changed here (see N19).
✓ a recorded checklist of each path screen at phone width (pass/fail + screenshot) exists before each customer demo; a failing screen blocks that demo path or is removed from DEMO.md.
✓ the laptop demo can show the phone view: either a real phone on the same network reaching the local stack (OIDC issuer/redirect hosts matching, N11) or a browser at phone width. Both rehearsed.
✓ no new mobile-specific features (offline, push, installable app) in this spec.

## §V Invariants

- pack apply never writes a raw `currentState`; only engine transitions.
- pack apply never leaves unmarked outbox rows for seeded records.
- pack content never contains a real person, patient, customer name or contact.
- reset with the same pack+version yields the same visible state as create.
- a computed (rollup/formula/lookup) value is never stored; money that must not drift (invoice amount) is a snapshot.
- `agent` is granted only to persona accounts the pack names; default seeded accounts unchanged.
- sandbox is invisible to prospects: no UI string says "sandbox" or "demo pack". The one deliberate exception is a neutral "Sample record" notice on the History tab of a pre-loaded request (see N14).
- rollup over cap errors loudly; never truncates silently.
- tracked specs/docs name verticals, never customers.
- pack config SQL is limited to insert/update/delete of the target tenant's own rows; the loader refuses anything else.

## §T Tasks

| id  | task                                                                                                      | phase | status                                                      | depends   |
| --- | --------------------------------------------------------------------------------------------------------- | ----- | ----------------------------------------------------------- | --------- |
| T0a | **human:** ADR for the line-items field (see line-items-field.md T0); replaces the rollup ADR             | 0     | done 2026-12-08 — ADR-026 accepted                          | —         |
| T0b | **human:** ADR-022 amendment — pack selection, `tenants.demo_pack`, persona `agent` grant                 | 0     | done 2026-12-08 — ADR-022 Amendment 1 accepted              | —         |
| T0c | **human:** choose module name (N1)                                                                        | 0     | done 2026-12-08 — `kit-consignment`                         | —         |
| T1  | pack schemas (Zod) + loader + content lint; `demo:validate`                                               | 1     | done                                                        | —         |
| T2  | apply engine: config SQL + entities (refs by key, state paths, relative dates, RNG)                       | 1     | done (history: option D)                                    | T1        |
| T3  | apply: teams, services, on-call, schedule rules (anchored), automation rules, personas                    | 1     | done                                                        | T2        |
| T4  | `.gitignore demo-packs/`, `DEMO_PACKS_DIR` in config, compose override + local-setup note                 | 1     | done                                                        | T1        |
| T5  | superseded by line-items-field.md T1–T5                                                                   | 2     | superseded (ADR-026 accepted)                               | —         |
| T6  | superseded by line-items-field.md T6–T9                                                                   | 2     | superseded (ADR-026 accepted)                               | T5        |
| T7  | superseded by line-items-field.md T5                                                                      | 2     | superseded (ADR-026 accepted)                               | T5        |
| T8  | migration: `tenants.demo_pack`, `demo_pack_version`; DTO + column grant; analytics annotation             | 3     | todo (#1261; /security-review at implementation)            | T1        |
| T9  | list-packs route; create payload `pack`; 400/404 rules                                                    | 3     | todo (#1261; /security-review at implementation)            | T8        |
| T10 | provisioning job: pack-apply step, persona `agent` authorization, handover persona label                  | 3     | todo (#1261; /security-review at implementation)            | T3,T9     |
| T11 | reset re-applies pack, records version                                                                    | 3     | todo (#1261; /security-review at implementation)            | T10       |
| T12 | platform-admin UI: pack picker, pack shown on list, handover persona column                               | 3     | todo (#1261; /security-review at implementation)            | T9        |
| T13 | isolation tests: two packs, platform_admin grants, cross-tenant refs                                      | 3     | todo (#1261; /security-review at implementation)            | T10       |
| T14 | consignment-kit config SQL (entities, fields, workflow, automation, views)                                | 4     | done 2026-12-08 (flow-only; the item table waits for #1259) | T1        |
| T15 | consignment-kit data plan (R11)                                                                           | 4     | flow-only done; item table waits for #1259                  | T3,T14    |
| T16 | consignment-kit DEMO.md + `demo:verify` path                                                              | 4     | done (flow-only)                                            | T15       |
| T17 | **human:** laptop rehearsal, kit pack                                                                     | 4     | todo                                                        | T16       |
| T18 | housekeeping config SQL (+ reuse core helpdesk)                                                           | 5     | done 2026-12-08                                             | T1        |
| T19 | housekeeping data plan (R12)                                                                              | 5     | done 2026-12-08                                             | T3,T18    |
| T20 | housekeeping DEMO.md + `demo:verify` path + rehearsal checklist                                           | 5     | done 2026-12-08                                             | T19       |
| T23 | phone audit: walk each housekeeping path screen at 390×844 + on a real phone; list defects (no fixes yet) | 5     | done 2026-12-08                                             | T20       |
| T24 | fix path-screen defects only (admin-ui); one issue per screen family                                      | 5     | done 2026-12-08                                             | T23       |
| T25 | **human:** decide QR-to-request (N9); if yes, spec it separately                                          | 5     | todo                                                        | —         |
| T21 | **human:** laptop rehearsal ×2 (one on a phone), housekeeping pack                                        | 5     | todo                                                        | T20,T24   |
| T22 | promote packs into repo (module seed + `demo/`), after ADR-020                                            | 6     | blocked-human                                               | T17,T21   |
| S1  | spike: what the UI reads for history/overdue/trends; options for backdating (N14)                         | 0     | done 2026-12-08                                             | —         |
| G1  | **human:** confirm option D (recommended) or pick A/B/C for history                                       | 0     | done 2026-12-08 — owner chose D                             | S1        |
| S2  | spike: interim `agent` role grant via sandbox provisioning code on a laptop                               | 0     | done 2026-12-08                                             | —         |
| S3  | spike: role-to-screen map for admin/agent/user                                                            | 0     | done 2026-12-08                                             | —         |
| S4  | **human:** phone-on-laptop reachability (N11)                                                             | 0     | todo                                                        | —         |
| T26 | `demo:apply` CLI: sandbox-only guard, `--wipe`, `--grant-roles`, persona login sheet                      | 1     | done                                                        | T2,T3     |
| T27 | tests: apply integration, idempotency, worker-vs-API shape contract, isolation                            | 1     | done (the shared-schema contract test, #1300)               | T2,T3,T26 |
| T28 | `demo:verify` (R13) for the housekeeping path                                                             | 2     | done 2026-12-08                                             | T19,T26   |
| T29 | docs: README index row, week-log, tracker, local-setup pack section                                       | 3     | done 2026-12-08                                             | T21       |

Phase 5 needs phases 1 and 3 only, not 2 or 4 — it can run in parallel with phase 4.
Phase 3 without T0b: T1–T3 + a CLI apply (`demo:apply <pack> --tenant`) still lets the laptop demo run; sandbox integration lands when the ADR lands.

phase gate: all unit + integration + isolation tests pass before advancing

### Spike findings (2026-12-08)

**S1 — history.** Overdue, due-soon and SLA-risk on the dashboards are computed at read time from `due_date` vs now (`view-builder.ts`). The analytics trend counts `entity_instances.created_at` per day. Only the per-ticket history tab reads `workflow_events`. No grant or trigger blocks `app_user` from updating `entity_instances.created_at` / `due_date` (the 0147 protection covers `workflow_events` only; confirm with a test in T27). So a fifth option exists:

- **D (recommended): engine create + transitions, then shift `entity_instances.created_at`, `due_date`, `updated_at` back in the same tenant context.** Fixes overdue ("Overdue 5d"), due-soon, trend charts and "created X days ago". No engine or schema change. Gap: the history tab of a backdated ticket shows seed-time events. Mitigation: DEMO.md rule — the audit-trail moment uses a ticket raised live during the demo, whose timeline is genuinely correct; never open the history tab of a seeded ticket. A/B remain available if that rule proves too fragile.
- Applies only to sandbox tenants (CLI guard); never runs on a real tenant.

**S2 — role grant.** `authorizeUser(userId, orgId, roles[])` in `packages/auth/src/zitadel-management.ts` is what provisioning calls (`sandbox-provisioning-worker.ts`). The CLI can call it with the provisioning credential to give persona accounts `agent`. No new Zitadel code.

**S3 — roles and screens.** Dashboard, analytics, records and request detail/create are shared screens; teams, services, roster, on-call, schedule rules, automations admin and entity types are admin-only. On the workflow board, a caller with neither `admin` nor `agent` is treated as "user": they see only tickets they created, are assigned or are mentioned on. Transitions are filtered by the viewer's roles, and **an empty `allowed_roles` means anyone** — pack configs leave it empty for staff-level steps (done, in progress) and restrict only supervisor-level steps (verify, reassign, escalate). Persona design follows: staff and resident = `user` (see their own work), supervisor/PM/technician-lead = `agent` (board of the project), owner/ops head = `admin`.

### Open decisions (human)

| id  | question                                                                                                                                                                                                                                                                                                                                                                                                                                           | options / recommendation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| N1  | Module name. Must cover implant stockists and other distributors of returnable sets.                                                                                                                                                                                                                                                                                                                                                               | `kit-consignment` (recommended: goods held out at a customer, billed on use) · `loaner-sets` · `case-kits`. Slug is immutable once seeded. **Decided 2026-12-08: `kit-consignment`.**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| N2  | Rollup scope for v1.                                                                                                                                                                                                                                                                                                                                                                                                                               | One hop, four aggregates, no stored values (as written). Multi-hop deferred.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| N3  | Multi-kit case (surgery using two kits).                                                                                                                                                                                                                                                                                                                                                                                                           | v1: one kit per Case; link two Cases. Revisit after the stockist session.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| N4  | How to show a time-based moment on demand.                                                                                                                                                                                                                                                                                                                                                                                                         | no run-now route exists on admin schedule-rules today. Options: anchor `next_fire_at` a minute or two ahead at apply · add an admin "run now" (engine/API change, own spec). Recommend anchoring; run-now only if rehearsal shows need.                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| N5  | Invoice snapshot mechanism.                                                                                                                                                                                                                                                                                                                                                                                                                        | automation must read the resolved computed total at the Billed transition. Verify automation-engine can; if not, engine gap → own item.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| N6  | Synthetic attachments (sticker photos, case sheets).                                                                                                                                                                                                                                                                                                                                                                                               | generated placeholders via @platform/files; AV scan path on local stack to be checked. Optional for v1.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| N7  | Domain roles beyond admin/agent/user (e.g. counter vs runner).                                                                                                                                                                                                                                                                                                                                                                                     | v1: same `agent` role, different persona/team. Distinct roles only if a transition must separate them.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| N8  | Board for R9: existing views vs new.                                                                                                                                                                                                                                                                                                                                                                                                               | check existing view_configs for group-by-state before building anything.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| N9  | QR code per location → pre-filled "raise request" form (fastest raising for residents/staff; a printed sheet per tower is a strong prop).                                                                                                                                                                                                                                                                                                          | the hosted ticket-create handoff already prefills workflow/title/remark from a URL, but entry needs a valid `appClientId` (origin tagging). Check whether a tenant-owned app client can be used. If yes → pack ships a printable QR sheet (own small spec). If no → out of scope.                                                                                                                                                                                                                                                                                                                                                                                        |
| N10 | Round checklists with completion % (items per round, ticked on a phone).                                                                                                                                                                                                                                                                                                                                                                           | needs the rollup (R6). v1 = one ticket per area-round. Revisit once rollup lands; shape = Round ticket + Checklist Item records.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| N11 | Phone on the laptop's network.                                                                                                                                                                                                                                                                                                                                                                                                                     | Zitadel issuer + OIDC redirect URIs are host-bound (local host names). Phone needs a reachable host name that matches. Test early; fallback = browser at phone width. Do not change IdP settings for a demo without a note in local-setup.                                                                                                                                                                                                                                                                                                                                                                                                                               |
| N12 | Mall site type.                                                                                                                                                                                                                                                                                                                                                                                                                                    | add-on to the housekeeping pack after the residential demo; different cadences (shift-based, tenant-store requests, footfall peaks), same pack structure.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| N14 | **History / time travel (largest risk).** `createEntity` rejects a past due date; `workflow_events.created_at` cannot be updated by `app_user` (0147). A believable 60-day, overdue and breached history cannot be written through the engine today.                                                                                                                                                                                               | A: engine `asOf` clock injection (entity-engine + workflow-engine contract change). B: SECURITY DEFINER function limited to sandbox tenants (0142 pattern; exception to event-log protection). C: no backdating — due dates in the future only, no trend story. Decide after S1 (G1). **Decided 2026-12-08: D.** The History tab of a pre-loaded request shows a neutral notice ("Sample record: the steps below were recorded when this sample data was loaded…"), shown only when a record's first step is dated more than an hour after the record itself, so it needs no marker and never appears on a record created live. Seeded step comments read "Sample data". |
| N15 | Reset does not wipe teams, services, on-call, schedule rules or `tenant_users`.                                                                                                                                                                                                                                                                                                                                                                    | Pack apply is idempotent by name for those objects; never relies on reset to clear them.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| N16 | Where apply code lives.                                                                                                                                                                                                                                                                                                                                                                                                                            | `apps/worker/src/demo-pack/` (no new package, no dependency-rule change); the sandbox job later calls the same code. Worker cannot import `apps/api`, so route logic for teams/rules is mirrored with a contract test.                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| N13 | What "residential houses" means: apartment towers, gated villas, or both.                                                                                                                                                                                                                                                                                                                                                                          | ask before building data; the pack's area names and request types depend on it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| N21 | **Formula fields do not run in this repo.** They are JavaScript evaluated with `isolated-vm`, which is not installed or declared in any `package.json`; the evaluator then returns null (ADR-003 EV-03). No module seed uses one. Every place this spec relies on a formula (`line_amount = qty × price`, per-case margin, R6 "field may be a formula") is void until this is decided.                                                             | Either install `isolated-vm` (native addon: Node version, supply-chain policy, ADR-003 already assumes it) or design without formulas. Not assumed here.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| N22 | **Entering used items is a data-entry problem, not an aggregation problem.** `entity_ref` fields do not create the links the "Linked" tab shows; a type without a workflow can only be created by an admin (`/entity-types/:id/records/new`); a type with a workflow, and every child ticket, requires title + due date + remark + severity. So "one record per used item, then roll them up" (R6/R8) is unusable for a live count of 6–12 pieces. | R6 (rollup) alone does not deliver the stockist's "count used → bill used". See the stockist path options (S1/S2) in the week-log; decision pending.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| N23 | **Decided 2026-12-08: S2.** Build a `line_items` field (spec [line-items-field](line-items-field.md)); the billing amount is a confirmed snapshot prefilled from the live total, not an automation copy (`set_field` writes a fixed value and cannot read a computed one). The Case carries billed amount and invoice number itself for now; an Invoice with lines follows by configuration.                                                       | Needs the human ADR (line-items T0) before any code.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| N17 | **The agent/admin board shows only the oldest 50 records and never loads more** (`workflow-records.tsx` fetches one page; the API returns oldest first, max 50 by default, 100 at most). Found in the phone audit: a pack with 163 requests showed an empty Open column.                                                                                                                                                                           | Pack capped at 42 requests (generator asserts it) so the board shows everything with room for live ones. A platform fix (newest first, or paging) is a product decision and a real-customer issue beyond 50 requests per workflow; recorded in pending review findings.                                                                                                                                                                                                                                                                                                                                                                                                  |
| N18 | Raising a request needs title, due date and remark; staff finish work by choosing a state in a dropdown on the request. Neither is "seconds" or "one tap".                                                                                                                                                                                                                                                                                         | Demo says so (DEMO.md). Defaults for due date and remark, and a one-tap "mark done", are product decisions under the mandatory-ticket-fields spec; not changed here.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| N19 | Phone gaps left alone: attachment box says "Click or drag files"; file picker has no type hint so Android may not offer the camera; the detail page asks for an admin-only endpoint (403) for ordinary users; text is 9–11px in places; the "Mandate" tab label is jargon to a resident; the board scrolls sideways.                                                                                                                               | Recorded in pending review findings.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| N20 | The personal dashboard shows the signed-in person's own work; the org rollup needs the org chart. Personas are bound to accounts in creation order, which does not follow the sandbox's org chart.                                                                                                                                                                                                                                                 | Escalations go to the Operations Head and overdue work to the project managers so those dashboards show real counts. Binding personas along the org chart is a follow-up.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

## §B Bugs / Backprop Log

| id  | what failed | root cause | promoted to §V? |
| --- | ----------- | ---------- | --------------- |

---

_spec is source of truth — update as decisions are made_
