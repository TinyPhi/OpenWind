# Architecture decision records

ADRs are written and accepted by humans. Agents may draft one under `docs/specs/` or in a pull
request, and a human places and accepts it. This index is the one place to see every number, its
status and what amends it. Update it, including the routing table below, in the same pull request that adds or changes an ADR. `CLAUDE.md` links here instead of repeating this list.

## Rules

- **Claim the number first.** Before drafting, comment on the tracking issue with the number you are
  taking, then open the pull request. The next free number is **030**. (025 was claimed twice in
  December 2026; this rule is why.)
- **One status vocabulary:** `Proposed` (under review), `Accepted`, `Superseded by ADR-NNN`. "Draft"
  is a pull-request state, not an ADR status.
- **Amend, do not rewrite.** An accepted ADR changes through a dated `## Amendment N (date)` section at
  the end, and an `**Amended by:**` line in its header. The original text stays readable.
- **Open questions need an owner or a trigger.** A question marked "still open" or "accepted default"
  names who decides and what would reopen it, or it is closed.
- **Say what you verified.** Claims about code should name the file, migration or issue they were
  checked against, and the date.
- **Cited paths and migrations must exist.** `pnpm check-adr-references` fails on a backticked repo path or
  migration name that is not in the checkout. A planned file, or one an ADR already says is gone, goes on
  `scripts/adr-reference-allowlist.json` with a reason; the entry must be removed in the PR that adds the file.
  Running it in CI is a `.github/` change for a human (#1258).

## Index

| ADR                                                              | Title                                      | Status                                | Amended by                      | Track         |
| ---------------------------------------------------------------- | ------------------------------------------ | ------------------------------------- | ------------------------------- | ------------- |
| [001](ADR-001-multitenancy.md)                                   | Multi-tenancy architecture                 | Accepted                              | Amendment 1                     | Core          |
| [002](ADR-002-workflow-engine.md)                                | Workflow engine state machine design       | Accepted                              | Amendment 1                     | Core          |
| [003](ADR-003-field-validation.md)                               | Entity field validation strategy           | Accepted                              | Amendment 1                     | Core          |
| [004](ADR-004-config-first-module-design.md)                     | Config-first module design                 | Accepted                              | Amendment 1                     | Core          |
| [005](ADR-005-module-optionality-and-tender.md)                  | Core vs. optional modules, and `tender`    | Accepted                              | Amendment 1 (2026-10-31)        | Core          |
| [006](ADR-006-per-workflow-ownership-admin-model.md)             | Per-workflow ownership/admin model         | Accepted                              | Amendment 1                     | Core          |
| [007](ADR-007-rls-workflow-config-tables.md)                     | RLS on workflow config tables              | Accepted                              | —                               | Core          |
| [008](ADR-008-api-key-credential-lifecycle-hardening.md)         | API key and credential lifecycle hardening | Accepted                              | —                               | 3A            |
| [009](ADR-009-connector-runtime-webhook-gateway-architecture.md) | Connector runtime and webhook gateway      | Accepted                              | —                               | 3A            |
| [010](ADR-010-inbound-partner-api-integration.md)                | Inbound partner API                        | Accepted                              | —                               | 3A            |
| [011](ADR-011-plugin-system.md)                                  | Plugin system                              | Accepted                              | —                               | 3B            |
| [012](ADR-012-third-party-api-ticket-access.md)                  | Third-party API access to tickets          | Accepted                              | —                               | 3A            |
| [013](ADR-013-unified-rate-limiting-strategy.md)                 | Unified rate limiting                      | Accepted                              | —                               | 3A            |
| [014](ADR-014-notification-sla-retry-escalation.md)              | Notification SLA, retry, escalation        | Accepted                              | —                               | 3E            |
| [015](ADR-015-observability-compliance.md)                       | Observability and compliance               | Accepted                              | —                               | 3D            |
| [016](ADR-016-oncall-routing.md)                                 | On-call routing and severity dispatch      | Accepted                              | —                               | 3E            |
| [017](ADR-017-temporal-scheduler.md)                             | Temporal scheduler                         | Accepted                              | —                               | 3F            |
| [018](ADR-018-ai-layer.md)                                       | AI layer                                   | Accepted (2026-12-21; 3C not started) | —                               | 3C            |
| [019](ADR-019-reporting-tenant-isolation.md)                     | Reporting tenant isolation (Superset)      | Accepted (Stage 2 gated)              | — (amended in place 2026-11-02) | 3G            |
| [020](ADR-020-module-ownership-model.md)                         | Module ownership model                     | Accepted (2026-12-21)                 | —                               | 3H            |
| [021](ADR-021-ticket-relations-and-participant-access.md)        | Ticket relations and participant access    | Accepted (2026-12-08)                 | —                               | 3H            |
| [022](ADR-022-sandboxing.md)                                     | Platform admin and the sandbox lifecycle   | Accepted                              | Amendment 1 (demo packs)        | Sandbox       |
| [023](ADR-023-openbao-secrets-manager.md)                        | OpenBao as the secrets manager             | Accepted (2026-12-09)                 | —                               | Ops           |
| [024](ADR-024-multi-lingual-ui.md)                               | Multi-lingual UI                           | Accepted                              | —                               | UI            |
| [025](ADR-025-whatsapp-ticket-alerts.md)                         | WhatsApp ticket alerts                     | Accepted (2026-12-08)                 | —                               | 3E            |
| [026](ADR-026-line-items-field.md)                               | Line-items field type                      | Accepted (2026-12-08)                 | Amendment 1                     | Entity engine |
| [027](ADR-027-line-items-reporting-projection.md)                | Reporting over line items                  | Proposed                              | —                               | 3G            |
| [028](ADR-028-workflow-and-entity-type-versioning.md)            | Workflow and entity-type versioning        | Accepted (2026-12-08)                 | —                               | Core          |
| [029](ADR-029-org-directory.md)                                  | Org directory                              | Accepted (2026-12-21)                 | —                               | Platform      |

## Read when touching

The routing table `CLAUDE.md` points at. Find the area you are about to change, read what it names, and check the index above for each ADR's status and amendments.

| Area                                                                                                 | Read                                                                                 |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Tenancy, RLS                                                                                         | ADR-001                                                                              |
| Workflow state machine, state override, segregation of duties                                        | ADR-002, `.claude/context/workflow-engine.md`                                        |
| Entity field validation, formula fields                                                              | ADR-003, ADR-026, `.claude/context/entity-engine.md`                                 |
| Line-items field (table of rows in a record), its editor and totals                                  | ADR-026                                                                              |
| Reporting over item lines (projection table)                                                         | ADR-027, ADR-019                                                                     |
| Editing workflow or entity-type definitions, field deletion, module upgrades                         | ADR-028, ADR-004                                                                     |
| Anything under `modules/`                                                                            | ADR-004 (config-first)                                                               |
| Module category / auto-provisioning (`tender`, `optional`), the module catalog                       | ADR-005                                                                              |
| Workflow ownership / access grants (accepted limitation: transition guards ignore `__accessUsers`)   | ADR-006                                                                              |
| RLS on entity_types/workflows/workflow_states/workflow_transitions, `tenant-purge.ts` state deletion | ADR-007                                                                              |
| `api_keys` (audit, expiry, rotation, scopes)                                                         | ADR-008                                                                              |
| Connector runtime, webhook gateway, outbound delivery (3A)                                           | ADR-009, `.claude/context/phase-3-primer.md`                                         |
| Public / partner-facing API (Tier 1 only)                                                            | ADR-010                                                                              |
| `packages/plugin-sdk`, plugin install/uninstall                                                      | ADR-011 (known gaps: #644)                                                           |
| Third-party ticket API (Phases A–G)                                                                  | ADR-012, `docs/third-party-api-design.md` (index), `docs/specs/third-party-api-*.md` |
| Rate limiting (`packages/redis/src/rate-limit.ts`, api middleware, auth middleware)                  | ADR-013                                                                              |
| `apps/worker/src/notification-*.ts`, `alert-worker.ts`                                               | ADR-014                                                                              |
| WhatsApp ticket alerts (`whatsapp-*` in `packages/notifications`, worker, api, admin-ui), NMS client | ADR-025, ADR-009, ADR-023                                                            |
| `packages/telemetry`, retention/erasure sweeps, event-log protection                                 | ADR-015, ADR-001 (Amendment 1)                                                       |
| Production TLS/HSTS, storage and backup encryption, production OpenBao                               | `docs/deployment-hardening.md`, `docs/local-setup.md`                                |
| Teams/services, on-call schedules, severity + labels, `resolve_oncall`, notification policies (3E)   | ADR-016, `docs/oncall-routing-design.md`                                             |
| `schedule_rules` / `schedule_executions`, scheduler tick (3F)                                        | ADR-017, `docs/temporal-scheduler-design.md`                                         |
| Reporting: `analytics_user` grants, Superset connection mutator, guest tokens, reporting audit (3G)  | ADR-019, ADR-001 (Amendment 1)                                                       |
| `packages/automation-engine`                                                                         | `.claude/context/automation-engine.md` (always `/security-review`)                   |
| Helpdesk/reimbursements/CRM modules, platform services, admin-ui generic views, no-code builders     | `.claude/context/phase-2-primer.md`                                                  |
| AI features, `packages/ai`, model calls (3C — not started)                                           | ADR-018 (accepting it does not start 3C)                                             |
| New modules, module ownership / placement (3H)                                                       | ADR-020, ADR-004, ADR-005                                                            |
| Ticket relations, child tickets, `__accessUsers` grants, access requests                             | ADR-021, ADR-006                                                                     |
| Platform admin, multi-org sandboxes (provision, reset, delete, handover), demo packs                 | ADR-022 (Amendment 1 for demo packs), `docs/specs/multi-org-sandbox.md`              |
| `packages/secrets`, OpenBao (startup loader, Transit, AppRole), production secrets delivery          | ADR-023, ADR-009, `docs/deployment-hardening.md`                                     |
| Admin-ui languages, `apps/admin-ui/src/locales`                                                      | ADR-024                                                                              |
| Org directory (`packages/org-directory`, org chart, sync)                                            | ADR-029, `docs/specs/org-directory.md`                                               |
| Parallel approval                                                                                    | Off-limits — `.claude/context/parallel-approval-pattern.md`, #65                     |

## Owner decisions recorded

Decisions taken by the owner outside the ADR text are recorded here, with where they were made, so the acceptance is traceable from the repository.

| Date       | Decision                                                                                                                                                                                                                                                                                                                                                                 | Recorded in                                                                               |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| 2026-12-07 | ADR-025 open questions OQ-1 to OQ-8 decided                                                                                                                                                                                                                                                                                                                              | [comment on #1230](https://github.com/TinyPhi/OpenWind/pull/1230#issuecomment-7473698960) |
| 2026-12-08 | ADR-022 Decisions 1 to 10 and ADR-024 accepted. ADR-022 Amendment 1 and the amendments to ADR-002 (the WE-04 process), ADR-003 and ADR-004 stay Proposed. The ADR-001 amendment records facts only. The ADR-006 amendment records facts for gaps 2 and 3 and, for gap 1, a reading of the ADR's own wording that the owner recorded.                                     | [comment on #1245](https://github.com/TinyPhi/OpenWind/pull/1245#issuecomment-7515554432) |
| 2026-12-08 | ADR-026 Q1 to Q3 (JSON in the record, per-table revision, new shared package), the closed-grammar computation and the billing snapshot                                                                                                                                                                                                                                   | [comment on #1245](https://github.com/TinyPhi/OpenWind/pull/1245#issuecomment-7515940420) |
| 2026-12-08 | The four Proposed amendments accepted: ADR-002 (WE-04 process, as written), ADR-003 (decisions 2 and 5 now, 1, 3 and 4 with ADR-026), ADR-004 (with the ADR-009 clarification), ADR-022 Amendment 1 (all six decisions; `/security-review` at implementation)                                                                                                            | [comment on #1245](https://github.com/TinyPhi/OpenWind/pull/1245#issuecomment-7516558578) |
| 2026-12-08 | ADR-026, ADR-028 and ADR-021 accepted as written; ADR-027 and ADR-020 stay Proposed; ADR-001 MT-01 resolved (30 days is the policy for completing a tenant or user erasure). The same comment settled ADR-002 WE-07 (check at activation), ADR-004 CF-02 (uninstall keeps data) and ADR-001 MT-05 for execution history (90 days)                                        | [#1264 comment](https://github.com/TinyPhi/OpenWind/issues/1264#issuecomment-7518945712)  |
| 2026-12-09 | ADR-023 accepted with an implementation-status section (most of its plan was already built); the ADR-001 annotation convention redefined (the grant-set test is the source of truth, the old migrations are not edited)                                                                                                                                                  | [#1264 comment](https://github.com/TinyPhi/OpenWind/issues/1264#issuecomment-7541017560)  |
| 2026-12-09 | The `X-API-Key-Expires-At` header is to be built (ADR-012 OQ-1); not an ADR acceptance                                                                                                                                                                                                                                                                                   | Owner, in conversation; built in #1295, and ADR-012 OQ-1 is resolved                      |
| 2026-12-14 | ADR-026 Amendment 1 (a line-items column may carry its own sensitivity; option B chosen 2026-12-13) accepted as written; Q1 answered: the total of a redacted column stays visible                                                                                                                                                                                       | [comment on #1364](https://github.com/TinyPhi/OpenWind/pull/1364#issuecomment-7679652709) |
| 2026-12-21 | ADR-018, ADR-020 and ADR-029 accepted as written (their open questions stay open; accepting ADR-018 does not start 3C). The ADR-001 amendment's `workflow_events` row corrected to the grant as it is after migration 0178 (`comment` withdrawn, owner decision 2026-12-09). #1333 Q1 answered: Zitadel only for now, stop at T1; any other provider needs an ADR first. |

## Waiting on a human decision

| Item                           | Needed                                                                                                              |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| ADR-018 OQ-1, OQ-2, OQ-6       | Settle before any 3C slice (the ADR was accepted on 2026-12-21; accepting it does not start 3C).                    |
| ADR-020 OQ-1 to OQ-4           | Confirm the proposed answers (the ADR was accepted on 2026-12-21).                                                  |
| ADR-027                        | Stays Proposed until the first report needs item lines. 026 and 028 were accepted on 2026-12-08, 029 on 2026-12-21. |
| Source model and edition split | Tracked in #778. Deliberately not written here: the detail is held in the maintainers' local notes.                 |
| Parallel approval (#65)        | Off-limits; ADR-002 WE-06 stays open until a human lifts it.                                                        |

## Verification

`docs/reviews/adr-review-2026-12-08.md` records the review that produced the amendments dated
2026-12-08, what was checked against the code, and the follow-up tickets.
