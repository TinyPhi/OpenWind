# Implementation Plan: Demo Packs — housing (residential housekeeping) scope

**Spec:** [demo-packs.md](demo-packs.md)
**Generated:** 2026-12-08
**Status:** phase 1 built (2026-12-08); phase 0 spikes S1–S3 done; G1 decided (option D); S4 open

**In scope:** pack format + validator, apply engine, `demo:apply` CLI (interim apply path), the residential housekeeping pack, `demo:verify`, phone audit + path fixes.
**Out of scope here:** rollup (T5–T7), consignment-kit (T14–T17), sandbox createSandbox/reset integration (T8–T13; ADR-022 Amendment 1 was accepted on 2026-12-08, so these are now tracked in #1261), mall variant (N12), QR (N9), checklist rounds (N10). Spec requirements R5–R11 are therefore not covered by this plan.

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
| S2: Interim role grant. **Done:** `authorizeUser()` in `packages/auth` is reusable; CLI `--grant-roles` calls it with the provisioning credential.                                                                                                                                                                                                                                                                                                  | R4          | done                            |
| S3: Role-to-screen map. **Done:** see spec "Spike findings". Empty `allowed_roles` = anyone; `user` sees own/assigned/mentioned tickets; supervisor tier needs `agent`.                                                                                                                                                                                                                                                                             | R12         | done                            |
| S4: **human**: phone-on-laptop reachability (N11): can a real phone sign in to the local stack? Result = real-phone or browser-at-phone-width path.                                                                                                                                                                                                                                                                                                 | R16         | todo                            |

## Phase 1 — Pack core and CLI

**Goal:** `pnpm demo:validate <pack>` and `pnpm demo:apply <pack> --tenant <id>` work, are re-runnable, and can never touch a real tenant.
**Gate:** unit + integration + isolation tests pass (`pnpm typecheck && pnpm lint && pnpm test && pnpm test:isolation`).

Code lives in `apps/worker/src/demo-pack/` (no new package, no dependency-rule change); a worker job for T10 later reuses it.

| task                                                                                                                                                                                                                                                                                                                 | requirement | status                               |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | ------------------------------------ |
| T1: pack Zod schemas, loader (path-traversal safe, size-limited), content lint (customer-name / email-looking strings; hard-coded UUIDs in config SQL rejected), `demo:validate`                                                                                                                                     | R1          | done                                 |
| T4: `DEMO_PACKS_DIR` in `@platform/config`; `/demo-packs/` in `.gitignore`; compose override note in `docs/local-setup.md`                                                                                                                                                                                           | R1          | done                                 |
| T2: apply engine part 1: run config SQL via the module placeholder contract; create entities via `createEntity`, reach states via `executeTransition` (system actor, outbox marked delivered); refs by key; seeded RNG; relative dates; history per G1 (until G1: records dated now)                                 | R2, R3      | done (history: option D, pending G1) |
| T3: apply engine part 2: teams, services, on-call schedules, schedule rules (anchored `next_fire_at`, R14), automation rules, personas → accounts; **idempotent by name**                                                                                                                                            | R2, R3, R14 | done                                 |
| T26: `demo:apply` CLI: refuses unless tenant exists and `is_sandbox`; refuses a non-empty tenant unless `--wipe` (reuses the reset worker's wipe set + cancels queued jobs); `--grant-roles` per S2; prints persona logins                                                                                           | R2, R4      | done                                 |
| T27: tests: schema/loader unit; apply integration on real Postgres (counts per state, refs resolved, dates, outbox delivered, second apply idempotent, wipe+reapply identical); contract test that worker-created teams/rules match API-created shape; isolation test (two tenants, no leakage; non-sandbox refused) | R2, R3, R15 | partial (contract test deferred)     |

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

## Order and parallelism

S1–S3 first (small, read-only). T1 and T4 do not depend on any spike, so they can start the moment the plan is approved. T2's history part and T19's history wait on G1. T18–T20 can start after T1.

## Kick-Off Prompt

```
Read docs/specs/demo-packs.md and docs/specs/demo-packs-tasks.md.

Do Phase 0 spikes S1–S3 first (read-only) and write the findings into the spec's
open-decisions table. Then implement Phase 1 tasks T1 and T4. Continue with T2, T3, T26, T27
only after approve-plan; history in T2 stays "dated now" until G1 is decided.

Rules:
- Do not begin Phase 2 until all Phase 1 tests pass
- Zero TypeScript in modules/; all new code in apps/worker/src/demo-pack/
- If you hit a decision not covered by the spec, stop and write it up — do not assume
- If a test fails, run: /spec amend §B to log it before fixing
- If the same bug class could recur, run: /spec amend §V to make it an invariant
```
