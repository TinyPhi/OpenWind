# Specs index

Feature specs written with `/spec`, plus their `-tasks.md` plan companions from `/spec-tasks`.
**Specs stay at their original path once shipped.** Only their `-tasks.md` companions are removed. Code comments and tests cite
`docs/specs/<name>.md`, so moving a spec breaks those references. Mark it `implemented` and
list it here instead.

Status values (`.claude/skills/spec/SKILL.md`): `draft` → `review` → `approved` → `in-progress` →
`implemented (PR #N)`, or `abandoned` (abandoned specs are deleted unless code cites them). When a spec's PR merges, update its header and this table in
the same PR.

Last reconciled: 2026-10-26 (#200).

## Open

| Spec                                                                  | Status      | Notes                                                                                                                                                                                                                                                                                                                        |
| --------------------------------------------------------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [mobile-work-app](mobile-work-app.md)                                 | draft       | Android and iOS app: my work, next steps, act, comment, push. Needs the mobile ADR before implementation.                                                                                                                                                                                                                    |
| [multi-lingual-support](multi-lingual-support.md)                     | approved    | Issue #200 — 11 languages, i18next, language selector in Settings, Indic fonts, no DB change. [ADR-024](../decisions/ADR-024-multi-lingual-ui.md). Tasks: [multi-lingual-support-tasks.md](multi-lingual-support-tasks.md)                                                                                                   |
| [identity-provider-requirements](identity-provider-requirements.md)   | draft       | What OpenWind needs from an identity provider, read from the code; a path to a provider-neutral layer; authNexus evaluated. Not a decision.                                                                                                                                                                                  |
| -------------------------------------------------------------------   | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------                                                                                                                   |
| [dashboard-severity-tags-origin](dashboard-severity-tags-origin.md)   | draft       | Not started — dashboard has no severity/tags/origin widgets yet                                                                                                                                                                                                                                                              |
| [module-upgrade-workflow](module-upgrade-workflow.md)                 | accepted    | #673, #1253 — versioned additive upgrades for installed modules; accepted 2026-12-18, T1 table + T6 installers built, the runner and the rest not started                                                                                                                                                                    |
| [mandatory-ticket-fields](mandatory-ticket-fields.md)                 | in-progress | Five mandatory fields on every ticket. PR 1 (title protected, fields visible, ticket page, schedule-rule user id) open; PR 2 (enforcement everywhere + backfill) next; T11 blocked on an ADR-012 amendment                                                                                                                   |
| [my-org-view](my-org-view.md)                                         | in-progress | Org View tab + team roster + view-as-subordinate on the dashboard, built on the org-directory tree. Built on `feat/my-org-view`; isolation test pending a CI run                                                                                                                                                             |
| [tenant-purge-identity-cleanup](tenant-purge-identity-cleanup.md)     | draft       | What a tenant purge should do about the Zitadel organisation and users, what Zitadel keeps after a deletion (its event store keeps profile values), and three decisions for the owner (#1265). Nothing built                                                                                                                 |
| [tenant-access-gate](tenant-access-gate.md)                           | in-progress | Check a login before the dashboard: tenant on this server, usable, OpenWind role; access-denied screen with countdown and full sign-out                                                                                                                                                                                      |
| [demo-packs](demo-packs.md)                                           | in-progress | Vertical demo packs for sandboxes; plan in demo-packs-tasks.md.                                                                                                                                                                                                                                                              |
| [line-items-field](line-items-field.md)                               | draft       | Table-of-rows field; ADR-026 accepted 2026-12-08, shared package in #1294, engine wiring next (#1259).                                                                                                                                                                                                                       |
| [line-items-column-sensitivity](line-items-column-sensitivity.md)     | approved    | Per-column sensitivity for line-items tables (option B, owner 2026-12-13); decisions are ADR-026 Amendment 1, accepted 2026-12-14. Code not started.                                                                                                                                                                         |
| [metric-definitions](metric-definitions.md)                           | in-progress | One definition of open, overdue, past SLA, resolved and the rest, and the surfaces that must agree (#1341).                                                                                                                                                                                                                  |
| [inspection-module](inspection-module.md)                             | review      | Review — a small review pack: a supervisor approves or returns an inspection captured in another product; reshaped 2026-12-24 after the line decision.                                                                                                                                                                       |
| [overview-dashboard](overview-dashboard.md)                           | in-progress | Staff Overview page: tiles and charts counted on the server (`GET /dashboard/overview`), for admins and agents; in place of Superset for the current prospects.                                                                                                                                                              |
| [integration-contract](integration-contract.md)                       | accepted    | #1472, PR #1484 — the one versioned contract between any product and OpenWind: source block, source update, events, write-back, health. The author agreed answers 2026-12-24; the reviewer (abmish) recorded their decisions, approved the second-review fixes, and PR #1484 merged the same day. Events wait on #1237       |
| [event-subscriptions](event-subscriptions.md)                         | approved    | #1597 for #1237 (ADR-010 Decision 3): admin and service-key subscriptions, signed ordered delivery, held events, erasure. Owner approved it as a spec only on 2026-12-25 (Q-1 to Q-8 answered); not a sign-off to build #1237. ADR-010 edits (OQ-5 closed, signing note) placed 2026-12-26                                   |
| [adr-002-amendment-4-draft](adr-002-amendment-4-draft.md)             | draft       | Agent-drafted text of ADR-002 Amendment 4 (transition outcomes, decisions D1–D3) for a human to place as Proposed; delete once placed                                                                                                                                                                                        |
| [transition-outcomes](transition-outcomes.md)                         | approved    | #1592 (owner PrabhuVijit, reviewer abmish): a transition declares an outcome; defines a deciding transition (approved or rejected, or an unlabelled move into a terminal state). Signed off 2026-12-25 (PR #1615); Q-9 answered 2026-12-26 (PR #1659: no-creator key notifies tenant admins); build tasks T2–T4 next         |
| [evidence-on-close](evidence-on-close.md)                             | approved    | Split out of #1472 (owner PrabhuVijit, reviewer abmish): a closing transition can require evidence; immutable, with pseudonymised erasure tombstones. `/spec-review` done and signed off by the owner 2026-12-25                                                                                                             |
| [trust-levels](trust-levels.md)                                       | approved    | Split out of #1472 (owner PrabhuVijit, reviewer abmish): self-reported, evidenced or source-confirmed on a closed work item. `/spec-review` done and signed off by the owner 2026-12-25 (no ADR text)                                                                                                                        |
| [stale-work-check-in](stale-work-check-in.md)                         | approved    | Split out of #1472 (owner PrabhuVijit, reviewer abmish): stale flag per state interval, owner check-in, manager escalation. `/spec-review` done and signed off by the owner 2026-12-25 (#1595)                                                                                                                               |
| [outbound-personal-data-register](outbound-personal-data-register.md) | approved    | #1599 (contract T21, part of #1505; owner PrabhuVijit, reviewer abmish): per-tenant register of outbound personal-data flows, admin read and CSV/JSON export; before contract T7 and T10. `/spec-review` done 2026-12-25; PR #1628 review round 8 fixed 2026-12-26; Q-1 to Q-10 decided and approved by the owner 2026-12-26 |
| [sla-warning-point](sla-warning-point.md)                             | approved    | Split out of #1472 (owner PrabhuVijit, reviewer abmish): a configurable SLA warning before the breach. `/spec-review` done and signed off by the owner 2026-12-25                                                                                                                                                            |
| [next-steps](next-steps.md)                                           | approved    | #1582 — what must happen on a record, who can do it and what is blocking this person; one engine answer for every client; ADR-033 claimed                                                                                                                                                                                    |
| [inbound-email](inbound-email.md)                                     | draft       | #1611 (contract T15, Phase 5) — inbound email & signed confirm links; pre-spec `/security-review` at [inbound-email-security-review-1611.md](../reviews/inbound-email-security-review-1611.md); free-text replies never approve; hard-blocked on T14 (#1609)                                                                 |
| [sheet-csv-import](sheet-csv-import.md)                               | draft       | #1612 (contract T16, Phase 6) — admin-only CSV/`.xlsx` import with dry-run preview and async BullMQ worker reusing T14 mapping and `source_slug`; hard-blocked on T14 (#1609)                                                                                                                                                |

## Implemented

| Spec                                                                                              | Tasks       | Shipped via                                                                      |
| ------------------------------------------------------------------------------------------------- | ----------- | -------------------------------------------------------------------------------- |
| [advisory-lock-direct-connection](advisory-lock-direct-connection.md)                             | —           | #853                                                                             |
| [audit-log-json-anonymization](audit-log-json-anonymization.md)                                   | —           | #860                                                                             |
| [automation-trigger-config-scoping](automation-trigger-config-scoping.md)                         | —           | see header                                                                       |
| [backup-dr-runbook](backup-dr-runbook.md)                                                         | —           | #482                                                                             |
| [due-date](due-date.md)                                                                           | —           | #347; restored 2026-12-24 after #619 deleted it, brought up to date, gaps in §B  |
| [export-audit-trail](export-audit-trail.md)                                                       | —           | #687                                                                             |
| [gdpr-erasure-coverage](gdpr-erasure-coverage.md)                                                 | ✓           | #681                                                                             |
| [hosted-ticket-create-handoff](hosted-ticket-create-handoff.md)                                   | —           | #542                                                                             |
| [modal-a11y-wave2](modal-a11y-wave2.md)                                                           | —           | #298                                                                             |
| [network-status-awareness](network-status-awareness.md)                                           | —           | #486                                                                             |
| [oncall-routing](oncall-routing.md)                                                               | —           | 3E Phases 1–4 (ADR-016; design: `docs/oncall-routing-design.md`); gaps #570 #571 |
| [oncall-team-rotation](oncall-team-rotation.md)                                                   | in progress | Teams with members, restricted roster, recurring rotation (ADR-016 addendum)     |
| [outbound-notifications-kill-switch](outbound-notifications-kill-switch.md)                       | ✓           | `isOutboundNotificationsEnabled` (worker)                                        |
| [outbox-automation-idempotent-consumption](outbox-automation-idempotent-consumption.md)           | ✓           | #372 / #380                                                                      |
| [plugin-system](plugin-system.md)                                                                 | ✓           | #397 (3B; gaps in #644)                                                          |
| [pool-load-test-tooling](pool-load-test-tooling.md)                                               | ✓           | T1–T3 shipped; T4–T5 (real run + results) deferred                               |
| [reporting-metadata-masking-repair](reporting-metadata-masking-repair.md)                         | —           | migrations 0117–0119 (3G)                                                        |
| [schedule-rules-mandate-fields](schedule-rules-mandate-fields.md)                                 | ✓           | #659                                                                             |
| [segregation-of-duties](segregation-of-duties.md)                                                 | —           | hardening                                                                        |
| [superset-embedded-dashboarding](superset-embedded-dashboarding.md)                               | —           | 3G Stage 1 (#663–#671)                                                           |
| [superset-standalone-with-zitadel](superset-standalone-with-zitadel.md)                           | —           | 3G Stage 2 (#663–#671)                                                           |
| [superset-gdpr-erasure](superset-gdpr-erasure.md)                                                 | —           | 3G Stage 2 gate (#728, #709, #716, #729, #731); draft                            |
| [superset-erasure-requests](superset-erasure-requests.md)                                         | in progress | #1212 PR 1 (expand) built, PR 2 (sweep switch) next                              |
| [team-assign-oncall-fallback](team-assign-oncall-fallback.md)                                     | —           | #659                                                                             |
| [temporal-scheduler](temporal-scheduler.md)                                                       | —           | 3F Phases 1–4 (ADR-017; design: `docs/temporal-scheduler-design.md`); gap #580   |
| [tender-management](tender-management.md)                                                         | —           | `modules/tender` (ADR-005)                                                       |
| [third-party-api-list-my-tickets](third-party-api-list-my-tickets.md)                             | —           | see header                                                                       |
| [third-party-api-origin-tagging](third-party-api-origin-tagging.md)                               | —           | #556                                                                             |
| [third-party-api-phase-a-key-management](third-party-api-phase-a-key-management.md)               | —           | #439 / #440 / #449                                                               |
| [third-party-api-phase-b-core-ticket-api](third-party-api-phase-b-core-ticket-api.md)             | —           | #461 / #484                                                                      |
| [third-party-api-phase-d-attachments](third-party-api-phase-d-attachments.md)                     | —           | #472 / #475                                                                      |
| [third-party-api-phase-e-status-transitions](third-party-api-phase-e-status-transitions.md)       | —           | #484                                                                             |
| [third-party-api-phase-f-access-logs](third-party-api-phase-f-access-logs.md)                     | —           | #489 / #546                                                                      |
| [third-party-api-phase-g-hardening](third-party-api-phase-g-hardening.md)                         | —           | #495 / #499 / #500                                                               |
| [third-party-api-workflow-fields-schema](third-party-api-workflow-fields-schema.md)               | —           | #521                                                                             |
| [third-party-key-external-org-mapping](third-party-key-external-org-mapping.md)                   | —           | #545                                                                             |
| [third-party-transition-role-mapping](third-party-transition-role-mapping.md)                     | —           | #514                                                                             |
| [ticket-severity-and-tags](ticket-severity-and-tags.md)                                           | ✓           | see header                                                                       |
| [user-erasure-anonymization](user-erasure-anonymization.md)                                       | —           | #690                                                                             |
| [vendor-approval](vendor-approval.md)                                                             | ✓           | #680 (live walk-through #691)                                                    |
| [workflow-ownership-admin](workflow-ownership-admin.md)                                           | —           | retroactive spec (ADR-006)                                                       |
| [retention-classes](retention-classes.md)                                                         | in-progress | Retention classes for workflow_events; sweeps run under tenant context; hold     |
| [state-override](state-override.md)                                                               | —           | hardening                                                                        |
| [user-data-export](user-data-export.md)                                                           | in-progress | #642 GDPR Art. 15/20 data-subject export; admin-only, JSON, 7-day expiry         |
| [event-log-protection](event-log-protection.md)                                                   | in-progress | Column-level UPDATE and a maintenance role for DELETE on workflow_events         |
| The third-party API specs are per-phase delivery detail. The cross-cutting rules and index live   |
| in [`docs/third-party-api-design.md`](../third-party-api-design.md), and the decision is ADR-012. |

## Removed after shipping

Once a spec ships, its `-tasks.md` plan companion is deleted unless code cites it or it still
tracks deferred work, because git history and the PR already hold that record. The spec itself
stays. On 2026-09-27 (#694) the tasks files for 14 shipped specs were removed (`backup-dr-runbook`,
`hosted-ticket-create-handoff`, `network-status-awareness`, `team-assign-oncall-fallback`,
`third-party-key-external-org-mapping` and the nine `third-party-api-*` specs), along
with the abandoned `workflow-id-based-linking` spec and its tasks file. Recover any of them with
`c=$(git log --diff-filter=D --format=%h -1 -- docs/specs/<name>.md); git show "$c^:docs/specs/<name>.md"`.

### Specs still cited by code

The 2026-09-18 docs restructure (PR #619, commit `94fbaa2`) deleted shipped specs that code
comments and tests still cite. Recover any of them with `git show 94fbaa2^:docs/specs/<name>.md`:

`2d-no-code-builders-reporting`, `api-request-observability`, `auto-logout-on-inactivity`,
`child-tickets`, `connector-kill-switch` (+tasks), `connector-polling-scheduler` (+tasks),
`group-e-withtenant-context-gaps`, `in-app-notification-hub`,
`local-disk-file-storage` (+tasks), `packages-ui-button-primitive`, `personal-dashboard`,
`security-group-b-api-access-control`, `settings-page-tabs-redesign`, `tenant-org-id-mapping`,
`tenant-scoped-rate-limit-195`, `ticket-alerts`, `ticket-live-updates`, `ticket-reference-linking`,
`workflow-open-ticket-creation` (+tasks).

The ADR drafts `adr-016-draft-oncall-routing` and `adr-017-draft-temporal-scheduler` were removed
in commit `88cd43c` (#591) once the ADRs were accepted. Recover them with
`git show 88cd43c^:docs/specs/<name>.md`.

These paths are cited but were never committed: `dashboard-severity-tags-origin-tasks`,
`docs-config-hygiene-193-203-204`, `port-nexus-ow-fixes`, `third-party-api-phase-c-interaction-api`,
`user-auth`.
