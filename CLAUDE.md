# CLAUDE.md — Platform Engineering Context

Loaded every session. Rules in `.claude/rules/` auto-load (`code-style`, `agent-behaviour`,
`git-conventions` always; `db-conventions`, `testing-conventions`, `security` when you touch
matching paths).

---

## What we are building

A modular, workflow-native business platform. Every module (CRM, helpdesk, HRMS,
reimbursements, etc.) is a configuration of three shared engines: Entity Engine, Workflow Engine
and Automation Engine. Modules are seed SQL plus a one-line stub `index.ts`, with no domain-logic
TypeScript in `modules/` (ADR-004). Full architecture: `docs/architecture-brief.md`.

## Read before touching

Open [docs/decisions/README.md](docs/decisions/README.md) first. Its "Read when touching" table maps each
area to the ADRs, specs and context docs to read, and its index gives every ADR's status and
amendments. Statuses there are authoritative. Three rules apply everywhere:

- ADRs are written and accepted by humans. Claim a number on the tracking issue before drafting.
- Parallel approval is off-limits (`.claude/context/parallel-approval-pattern.md`, #65).
- Any change to `packages/automation-engine` gets `/security-review`
  (`.claude/context/automation-engine.md`).

The security-relevant areas, in case you skip the index:

| Area                                                                                              | Read                                         |
| ------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Tenancy, RLS, `analytics_user` grants, reporting                                                  | ADR-001 (Amendment 1), ADR-019               |
| `workflow_events`, retention and erasure sweeps                                                   | ADR-001 (Amendment 1), ADR-015               |
| Workflow ownership, access grants (accepted limitation: transition guards ignore `__accessUsers`) | ADR-006                                      |
| RLS on workflow config tables, `tenant-purge.ts` state deletion                                   | ADR-007                                      |
| `api_keys` (audit, expiry, rotation, scopes)                                                      | ADR-008                                      |
| Connector runtime, webhook gateway, outbound delivery, SSRF guards                                | ADR-009, `.claude/context/phase-3-primer.md` |
| Third-party ticket API and partner keys                                                           | ADR-012, `docs/third-party-api-design.md`    |
| Rate limiting                                                                                     | ADR-013                                      |
| `packages/secrets`, OpenBao, production secrets                                                   | ADR-023, `docs/deployment-hardening.md`      |

Status and history: `docs/tracker/roadmap-tracker.md` and `docs/tracker/week-log/`, one file per
session. The frozen pre-2026-08-14 log is `week-log/archive/week-log.md`; never edit it. Specs are
indexed in `docs/specs/README.md`.

`docs/sup-docs/` is **gitignored and local-only** (the owner's strategy, pricing and GTM notes).
Never assume a contributor can see it, never cite it from a tracked doc, and never put tracking
content in it.

---

## Current focus

**Phase 3 — Scale & Extensibility.** Phase 1 ✅ 2026-05-21, Phase 2 ✅ 2026-06-18. PR/issue detail
and live % live **only** in [roadmap-tracker.md](docs/tracker/roadmap-tracker.md). Edit this table
only when a track's headline changes (started / done / blocked).

| ID    | Track                                                           | Headline                                                                                                      |
| ----- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| 3A    | Integration layer — connector runtime, partner API, marketplace | 🟡 Runtime + partner API (ADR-012 A–G) shipped; connectors #368 + marketplace UI #369 not started             |
| 3B    | Plugin system — Module Federation, slot registry                | ✅ Done (#397); 2 known gaps tracked in #644                                                                  |
| 3C    | AI layer — automation gen, workflow suggestion, RAG             | 🔴 Not started; ADR-018 Accepted (2026-12-21) — starting 3C is a human scope call (#18, #614–618)             |
| 3D    | Observability + compliance — OTel, Prometheus, GDPR             | ✅ Done (#503–507, ADR-015)                                                                                   |
| 3E    | On-call routing & severity-based notification                   | 🟡 Phases 1–4 merged (ADR-016); WhatsApp ticket alerts (ADR-025, #1220); gap: SMS/voice delivery (#570)       |
| 3F    | Temporal scheduler — auto-create tickets on schedule            | 🟡 Phases 1–4 merged (ADR-017); schedule alert rules shipped (#867); no open gap issues                       |
| 3G    | MIS reporting — in-app dashboards; Superset optional            | 🟡 Stages 1–2 merged (#663–671); ADR-019 accepted (#707); Stage 2 off; Superset out of scope now (ADR-019)    |
| 3H    | Cross-functional workflow visibility                            | 🟡 Phase 1 merged — vendor-approval seed module (#680); live walk-through #691; ADR-020 Accepted (2026-12-21) |
| 3-OPS | Deferred ops/infra concerns                                     | 🔴 Not started (#6)                                                                                           |

Also active outside this table, with no track ID (see "Spec-driven efforts outside the track table" in
the tracker): the multi-org sandbox ([spec](docs/specs/multi-org-sandbox.md), ADR-022 Accepted) and
org-directory (shipped 2026-09-30 to 10-01, [spec](docs/specs/org-directory.md)).

No phase or track starts without explicit human sign-off. New review findings go through
[docs/reviews/pending-review-findings.md](docs/reviews/pending-review-findings.md); file an issue
before picking one up.

**Delivery:** every change runs Plan → Code → Review → Docs → Ship, guided by hooks documented
once in [.claude/README.md](.claude/README.md). The completion contract is
[definition-of-done.md](.claude/references/definition-of-done.md). The hooks are guardrails, not a
security boundary; CI plus human PR review is the real gate.

**Off-limits (never touch autonomously):** parallel approval code (#65) · ADR files in
`docs/decisions/` (humans write them) · schema cache / `redis.keys()` fix (deferred to load
testing, #4).

---

## Repository layout

```
apps/
  api/            Hono API server
  worker/         BullMQ workers (outbox, automations, SLA, schedule tick, notifications, AV scan)
  admin-ui/       Refine + shadcn/ui — the single UI for agents, admins and customers (RBAC);
                  apps/portal is only a workspace stub (source removed in PR #211)
packages/
  db/             Drizzle schema, migrations, client
  entity-engine/  workflow-engine/  automation-engine/
  auth/           Identity provider adapter (Zitadel, ADR-032) + RBAC helpers
  notifications/  Novu wrapper
  files/          Tenant-scoped local-disk storage + async ClamAV scan (PR #340; async exports moved to local storage in #787)
  audit/          Append-only audit log
  config/         Zod-validated env — import from @platform/config
  logger/         Structured pino logger
  redis/          Shared ioredis client + rate-limit helper
  secrets/        OpenBao client
  connector-sdk/  plugin-sdk/   Phase 3 extension SDKs
  ui/             Shared design system (shadcn/ui + tokens)
  ai/             Anthropic SDK wrapper + RAG helpers
  teams/          Teams/services/on-call primitives + shared cross-tenant FK helper (3E/3F)
  org-directory/  Org chart from Zitadel metadata: importer, tree build, sync, query API
  line-items/     Exact-decimal expression evaluator and table rules, shared by API and admin-ui (ADR-026)
  scheduler/      Cron + next-fire, timezone/template validation, cross-tenant ref checks (3F)
  telemetry/      OTel, Prometheus metrics, PII-scrubbed Sentry (3D)
  tsconfig/       Shared TypeScript base configs
modules/          Seed SQL + one-line stub index.ts per module
tests/            integration/ · isolation/ (tenant RLS, every db/ PR) · e2e/
```

## Dependency rule (ESLint-enforced; `pnpm dep:check` checks the transitive graph)

```
apps/*             → packages/*
modules/*          → packages/*   (no cross-module imports ever)
entity-engine      → db, line-items
workflow-engine    → db, entity-engine
automation-engine  → db, workflow-engine, entity-engine, teams, audit
teams              → db only
scheduler          → db, teams, config, logger   (no package-specific boundary rule yet)
org-directory      → db, auth, config, logger    (ESLint and `pnpm dep:check` both enforce it, ADR-029)
line-items         → nothing                      (ESLint and `pnpm dep:check` both enforce it, ADR-026; entity-engine imports it,
                                                   admin-ui will when the editor lands)
```

Cross-module communication goes through the event bus, the entity-engine relations API, or tRPC
only. To check what depends on a file, run `pnpm dep:impact -- '<path-regex>'`. A stale `dist/`
makes it under-report, so treat an empty result as inconclusive and cross-check with grep (see
`.claude/context/dependency-graph.md`).

---

## Commands

Everything is containerized. `docker compose up -d` is the standard way to run the app, in dev and
on servers alike. It starts Postgres, PgBouncer, Redis, OpenBao, ClamAV, `ow-backend`,
`ow-frontend` and `ow-worker`. Zitadel is a separate compose project (`../zitadel/`, joined via the
external `openwind_zitadel` network). `pnpm dev` is host-mode hot reload for tight loops only; it
is not what CI or servers run.

```bash
docker compose up -d                          # default stack
docker compose --profile notifications up -d  # + Novu
docker compose --profile observability up -d  # + Prometheus/Grafana/Alertmanager/OTel collector
docker compose --profile reporting up -d      # + Superset (3G, optional) (also: tools, bootstrap)
pnpm typecheck && pnpm lint && pnpm test && pnpm test:isolation   # exit condition
pnpm test:e2e         # end-to-end API tests (needs the stack)
pnpm db:migrate       # run pending migrations
pnpm db:seed          # seed development data
pnpm pr:preflight     # before the first push: commit messages, prettier, guardrails, scripts typecheck
pnpm typecheck:scripts  # scripts/ typecheck (turbo does not cover it)
pnpm changelog:check  # validate changelog.d/ fragments; a PR adds a fragment, never edits CHANGELOG.md
pnpm changelog:build  # release time: put the fragments into CHANGELOG.md and delete them
pnpm release:prepare 0.1.0  # start a release: version heading in CHANGELOG.md, on a branch (docs/runbooks/releasing.md)
pnpm check-module-names  # engines and apps must not name a module; today's exceptions are in scripts/module-name-baseline.json
```

A new git worktree has no commit hooks (`core.hooksPath` is the generated, gitignored `.husky/_`), so
commitlint and lint-staged do not run there. Run `pnpm pr:preflight` before pushing; Claude's push gate runs
its commit-message check on every `git push`.

macOS: OrbStack, not Docker Desktop. Windows: run isolation/e2e in CI or WSL2. Full setup:
`docs/local-setup.md`.

---

## When stuck

1. Read the relevant ADR, then the existing tests — they document expected behavior precisely.
2. Check `.claude/context/` for the engine guide.
3. Check `docs/tracker/roadmap-tracker.md` before changing scope.
4. If a decision isn't covered by an ADR, stop and write it up in BLOCKERS.md. ADRs are
   human-authored, so a human writes the ADR before you implement.

**Dep bumps:** every security override pin lives in `pnpm-workspace.yaml` `overrides:` (pnpm v11
ignores `package.json`'s `pnpm.overrides`), with its advisory and rationale as an inline comment
plus a "Deferred" block. Never remove a pin without reading its comment. Record new advisories
there, not here.
