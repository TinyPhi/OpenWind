# Implementation Plan: Demo Packs — housing (residential housekeeping) scope

**Spec:** [demo-packs.md](demo-packs.md)
**Generated:** 2026-12-08
**Refreshed:** 2026-12-15, checked against what is merged and against a live local instance.
**Status:** 17 of the 19 items below are done. The two left are human: **S4** (can a real phone sign in to the local stack) and **T21** (two rehearsals, one on a phone). Phases 0 to 2 are complete; phase 3 waits on T21.

**In scope:** pack format + validator, apply engine, `demo:apply` CLI (interim apply path), the residential housekeeping pack, `demo:verify`, phone audit + path fixes.
**Out of scope here:** rollup (T5–T7, superseded by line items), consignment-kit (T14–T17: built as a flow-only pack, items table waits for #1259; its status is in the spec's §T table), sandbox createSandbox/reset integration (T8–T13; ADR-022 Amendment 1 was accepted on 2026-12-08, tracked in #1261, not built), mall variant (N12), QR (N9), checklist rounds (N10). Spec requirements R5–R11 are therefore not covered by this plan.

**Where the spec and this file disagree, the spec's §T table is the source of truth**, and this file follows it. See [Where this stands](#where-this-stands-2026-12-15) and [Documents and run order](#documents-and-run-order).

Requirements covered: R1, R2, R3, R4 (interim), R12, R13, R14, R15, R16.

## What the code review found (shapes the plan)

| finding                                                                                                                                                            | consequence                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Teams, services, on-call schedules and schedule rules are inserted by API route handlers, not package functions.                                                   | Apply engine writes them directly in `apps/worker`, reusing the validators exported from `packages/scheduler` and `packages/teams` (cron, interval floor, cross-tenant refs). Precedent: `sandbox-module-install.ts` duplicates `ModuleService` for the same boundary reason. Risk: drift → contract test (T27). |
| Sandbox reset wipes business data only. Teams, services, on-call, schedule rules and `tenant_users` are **not** wiped (`RESET_TENANT_TABLES`).                     | Re-applying a pack must be idempotent for config objects (match by name), or rehearsal #2 duplicates teams and rules.                                                                                                                                                                                            |
| `createEntity` rejects a due date at or before creation time; `workflow_events.created_at` cannot be updated by `app_user` (event-log-protection, migration 0147). | Past-due and 60-day history cannot be made through the engine as it stands. **This is the plan's biggest risk** → spike S1 + human decision G1 before T2 builds history.                                                                                                                                         |
| Existing sandbox seed skips `entity_ref` fields and uses a hardcoded TS table.                                                                                     | Pack apply resolves refs by key itself (T2).                                                                                                                                                                                                                                                                     |
| Seeded records use real `createEntity` + `executeTransition` with system actor and outbox rows marked delivered.                                                   | Keep exactly this pattern (§V).                                                                                                                                                                                                                                                                                  |
| Persona accounts are `admin`/`user` only; supervisor/PM views need `agent`.                                                                                        | Interim role grant via the sandbox's Zitadel provisioning code (S2).                                                                                                                                                                                                                                             |

## Phase 0 — Spikes and decisions (read-only, no source edits)

**Goal:** remove the three unknowns that could invalidate the pack design.
**Gate:** each spike has a written finding in the spec (§T open decisions) and G1 is decided by a human.

| task                                                                                                                                                                                                                                                                                                                                                                                                                                                | requirement | status                          |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | ------------------------------- |
| S1: Time-travel spike. What does the UI read for ticket history, overdue, SLA breach and trends: `workflow_events`, `audit_log`, `entity_instances.created_at`, due date? List every field a believable 60-day history must backdate. Write up options A (engine clock injection, `asOf`), B (SECURITY DEFINER function limited to sandbox tenants, same pattern as trial extend/end in migration 0142), C (no backdating; future-dated work only). | R3, R12     | done                            |
| G1: **human** confirms **D** (recommended, see spec "Spike findings") or picks A/B/C. D = engine create + transitions, then shift `entity_instances` dates back in sandbox tenants; no contract change; history tab of seeded tickets shows seed time (DEMO.md rule covers it).                                                                                                                                                                     | R3          | done 2026-12-08 — owner chose D |
| S2: Interim role grant. **Done:** `authorizeUser()` in `packages/auth` is reusable; CLI `--grant-roles` calls `ensureUserRoles()`, which adds the role to an authorization the account already holds (#1301).                                                                                                                                                                                                                                       | R4          | done                            |
| S3: Role-to-screen map. **Done:** see spec "Spike findings". Empty `allowed_roles` = anyone; `user` sees own/assigned/mentioned tickets; supervisor tier needs `agent`.                                                                                                                                                                                                                                                                             | R12         | done                            |
| S4: **human**: phone-on-laptop reachability (N11): can a real phone sign in to the local stack? Result = real-phone or browser-at-phone-width path.                                                                                                                                                                                                                                                                                                 | R16         | todo                            |

## Phase 1 — Pack core and CLI

**Goal:** `pnpm demo:validate <pack>` and `pnpm demo:apply <pack> --tenant <id>` work, are re-runnable, and can never touch a real tenant.
**Gate:** unit + integration + isolation tests pass (`pnpm typecheck && pnpm lint && pnpm test && pnpm test:isolation`).

Code lives in `apps/worker/src/demo-pack/` (no new package, no dependency-rule change); a worker job for T10 later reuses it.

| task                                                                                                                                                                                                                                                                                                                 | requirement | status                                        |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | --------------------------------------------- |
| T1: pack Zod schemas, loader (path-traversal safe, size-limited), content lint (customer-name / email-looking strings; hard-coded UUIDs in config SQL rejected), `demo:validate`                                                                                                                                     | R1          | done                                          |
| T4: `DEMO_PACKS_DIR` in `@platform/config`; `/demo-packs/` in `.gitignore`; compose override note in `docs/local-setup.md`                                                                                                                                                                                           | R1          | done                                          |
| T2: apply engine part 1: run config SQL via the module placeholder contract; create entities via `createEntity`, reach states via `executeTransition` (system actor, outbox marked delivered); refs by key; seeded RNG; relative dates; history per G1 (until G1: records dated now)                                 | R2, R3      | done (history: option D, pending G1)          |
| T3: apply engine part 2: teams, services, on-call schedules, schedule rules (anchored `next_fire_at`, R14), automation rules, personas → accounts; **idempotent by name**                                                                                                                                            | R2, R3, R14 | done                                          |
| T26: `demo:apply` CLI: refuses unless tenant exists and `is_sandbox`; refuses a non-empty tenant unless `--wipe` (reuses the reset worker's wipe set + cancels queued jobs); `--grant-roles` per S2; prints persona logins                                                                                           | R2, R4      | done                                          |
| T27: tests: schema/loader unit; apply integration on real Postgres (counts per state, refs resolved, dates, outbox delivered, second apply idempotent, wipe+reapply identical); contract test that worker-created teams/rules match API-created shape; isolation test (two tenants, no leakage; non-sandbox refused) | R2, R3, R15 | done (the shared-schema contract test, #1300) |

`/security-review` before ship: CLI guard against real tenants, loader path handling, raw SQL executed in tenant context.

## Phase 2 — Residential pack and verification

**Goal:** a believable residential housekeeping tenant, verified by script.
**Gate:** `demo:validate` clean; `demo:apply` twice (with `--wipe`) gives identical visible state; `demo:verify` green right after apply and after re-apply.

Pack lives in gitignored `demo-packs/housekeeping-residential/`; names are synthetic; no customer name anywhere.

| task                                                                                                                                                                                                                                                                                           | requirement | status          |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | --------------- |
| T18: config SQL: request/round entity types, workflow (open → assigned → in progress → done → verified, escalation path), SLA, automation (escalate on breach, notify supervisor), view configs; fields minimal (title only required)                                                          | R12         | done 2026-12-08 |
| T19: data plan: ≥2 projects with towers/blocks/clubhouse/lobbies/lifts/basements/gardens; teams per project; on-call per project; round schedule rules per area/shift; 7 personas; ~60 days of history (per G1); repeat-offender areas; resident requests                                      | R3, R12     | done 2026-12-08 |
| T20: `DEMO.md`: 3 moments (register → live rounds; phone request routes; owner/ops-head overview with an escalated breach), per-persona login sheet, rehearsal checklist, do-not-show list (no WhatsApp/SMS, no QR, no checklist %, no mall)                                                   | R12         | done 2026-12-08 |
| T28: `demo:verify`: runs the DEMO.md path and asserts each step. v1 = engine/API level as admin plus role-simulated transitions (negative test for `user` on gated transitions); a UI-level pass stays a human rehearsal item. Passes after apply and after re-apply; restores state when done | R13, R4     | done 2026-12-08 |

## Phase 3 — Phone and rehearsal

**Goal:** the path works on a phone and has been rehearsed.
**Gate:** R16 checklist all pass (or the failing screen is cut from DEMO.md); two rehearsals complete.

| task                                                                                                                                                                            | requirement | status                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | ------------------------------------------------------------------ |
| T23: phone audit: each path screen at 390×844 and on a real phone (S4); defect list with screenshots, no fixes                                                                  | R16         | done 2026-12-08 (harness: real UI + real API, 390×844 and 360×800) |
| T24: fix path-screen defects only (admin-ui), one issue per screen family; presentational-only changes likely need `[skip-tests-check]` or a test (check before opening the PR) | R16         | done 2026-12-08 (touch targets only; rest recorded)                |
| T21: **human** rehearsal ×2 (one on a phone), from the laptop, start to finish, with `--wipe` re-apply between runs                                                             | R12, R16    | todo                                                               |
| T29: docs: spec status → in-progress, row in `docs/specs/README.md`, week-log entry, roadmap-tracker row (no-track-ID efforts list), `docs/local-setup.md` pack section         | —           | done 2026-12-08                                                    |

## Where this stands (2026-12-15)

| Phase                   | Result                                                                                                                        |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| 0, spikes and decisions | S1, G1 (owner chose D), S2, S3 done. **S4 open (human).**                                                                     |
| 1, pack core and CLI    | T1, T2, T3, T4, T26, T27 done. Engine and CLI merged (#1298, #1326, #1327, #1345).                                            |
| 2, residential pack     | T18, T19, T20, T28 done. Checked 2026-12-15: `demo:validate` passes and `demo:verify` passes 28 of 28 against a live sandbox. |
| 3, phone and rehearsal  | T23, T24, T29 done. **T21 open (human).**                                                                                     |

**Open, in order of what blocks a first demo**

1. **T21**: two rehearsals of the housekeeping pack (one on a phone), with `--wipe` between runs. This is the real gate.
2. **S4**: can a real phone sign in to the stack on the laptop? Decides whether the phone path is a real phone or a browser at phone width.
3. **T25**: decide whether QR-to-request is wanted (N9). Only then is it specified.
4. Not this plan, but part of "all demo work": the kit-consignment rehearsal (T17) and its phone audit, the items table (#1259), pack selection on sandbox create and reset (#1261, T8–T13), promoting a generic pack into the repo (T22, blocked on ADR-020).

**Since this plan was written:** a sandbox can be created without the core modules (`installCoreModules`, #1365 and #1366), which removes the sample data that otherwise mixes into a vertical demo's dashboard.

## Documents and run order

The demo is run in this order. Each step names the document that holds the detail. Pack content (scripts, personas, data) is in the **private packs repository** cloned to `demo-packs/`; the rest is in this repository.

| Step | What                                                                                                                                                                                                  | Where it is written down                                                                                                                                                           |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | What a pack is, its rules, requirements and task status                                                                                                                                               | [demo-packs.md](demo-packs.md) (§G goal, §R requirements, §T tasks); this file for the housekeeping plan                                                                           |
| 1    | Stand up the stack (Docker, Zitadel, app, worker)                                                                                                                                                     | [docs/local-setup.md](../local-setup.md), "First-time setup"; sign-in options in [identity-options.md](../identity-options.md)                                                     |
| 2    | Create a sandbox in the platform-admin dashboard, **with "Include the standard business modules" unticked**; set a trial length that outlasts the pilot                                               | [docs/local-setup.md](../local-setup.md), "Demo packs"; how sandboxes work in [multi-org-sandbox.md](multi-org-sandbox.md) and [ADR-022](../decisions/ADR-022-sandboxing.md)       |
| 3    | Load and check the pack: `demo:validate`, `demo:apply <pack> --tenant <id> --wipe --grant-roles`, `demo:verify`                                                                                       | [docs/local-setup.md](../local-setup.md), "Demo packs"                                                                                                                             |
| 4    | Sign in as each persona (handover screen in the dashboard)                                                                                                                                            | [multi-org-sandbox.md](multi-org-sandbox.md) R3 (the seeded accounts and their passwords), R5 (the handover) and R13 (the sandbox's login link); the pack's `DEMO.md` "Who is who" |
| 5    | Run the demo and tick the rehearsal checklist                                                                                                                                                         | The pack's `DEMO.md` (in the private repository): the three moments, rules of the road, "if something goes wrong", rehearsal checklist                                             |
| 6    | Read the numbers on the dashboards                                                                                                                                                                    | [metric-definitions.md](metric-definitions.md), [overview-dashboard.md](overview-dashboard.md)                                                                                     |
| 7    | Reset between runs: `demo:apply ... --wipe` again. **A Reset in the dashboard on a sandbox created without the core modules wipes the pack's records and puts nothing back**, so apply the pack again | [docs/local-setup.md](../local-setup.md), "Demo packs"; Reset is R7 in [multi-org-sandbox.md](multi-org-sandbox.md)                                                                |

What a pack cannot show yet is listed in its own `DEMO.md` ("Rules of the road"); for the kit pack that includes the items table (see [line-items-field.md](line-items-field.md) and ADR-026).
