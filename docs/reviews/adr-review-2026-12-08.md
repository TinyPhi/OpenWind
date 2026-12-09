# ADR review, 2026-12-08

Scope: ADR-001 to ADR-024 on `main`, the open ADR-025 proposal (PR #1230, WhatsApp alerts), and two
local drafts (line items, reporting projection). Nothing here has been edited in `docs/decisions/`.

**How deep this went.** Every ADR was checked for status, header, open questions, deferred items and
implementation-status blocks. Claims were checked against code for the items marked "verified". The
design bodies of ADR-001 to 003 and 009 to 012 were not re-read line by line, and open-question
answers dated 2026-08-24 or 2026-09-28 were not re-verified against today's `main`.

Kinds: **ADR edit** (a human edits `docs/decisions/`), **ticket** (code or doc work elsewhere),
**decision** (the owner chooses first).

---

## 1. Numbering collision (act first)

PR #1230 proposes `ADR-025-whatsapp-ticket-alerts.md`, and issues #1228 and #1229 already cite it.
The local drafts also used 025 and 026. Renumber the drafts:

| Draft                     | New number | Files to rename                                                    |
| ------------------------- | ---------- | ------------------------------------------------------------------ |
| Line-items field          | ADR-026    | `docs/specs/adr-025-draft-line-items-field.md` and every reference |
| Reporting over item lines | ADR-027    | `docs/specs/adr-026-draft-line-items-reporting-projection.md`      |

There is no ADR index, so nothing prevents this recurring (item P1-8).

---

## 2. P1: the ADR is wrong, contradicts shipped code, or hides a decision

| #    | ADR                         | Finding                                                                                                                                                                                                                                                                                                                                                                                                                                    | Evidence (verified)                                                                                                                                                                                                                         | Change                                                                                                                                                                                                                                                     | Kind                         |
| ---- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| P1-1 | ADR-003, ADR-004, ADR-009   | Formula fields and the `script` action are described as working sandboxed features. Neither exists. `isolated-vm` is not declared in any `package.json` or installed, so every formula returns `null`. The action schema has no `script` type.                                                                                                                                                                                             | `formula-evaluator.ts` imports it; no manifest lists it; `apps/api/src/routes/automation-rules/schemas.ts` lists 11 action types, none `script`. The admin UI still offers "formula" in the field-type list (`entity-types/detail.tsx:71`). | Amend ADR-003 (formula section) and ADR-004 (escape hatch 1) to say what shipped. **Decision:** build a closed-grammar evaluator shared with the line-items ADR and retire `isolated-vm` (recommended), or install `isolated-vm` under `/security-review`. | ADR edit + decision + ticket |
| P1-2 | ADR-002                     | WE-02 says transitions are "irreversible by design" and that no UPDATE or DELETE path "will be added". A guarded state override has shipped (migration 0146, `state-override` spec, isolation test) and #778 lists it as needing an ADR.                                                                                                                                                                                                   | `0146_workflows_state_override.sql`, `apps/api/tests/isolation/state-override.isolation.test.ts`, `docs/specs/state-override.md` opens with "Transitions are irreversible by design (ADR-002 WE-02)".                                       | Amend ADR-002: WE-02 stands for ordinary transitions; add the override as the one sanctioned exception, with its guard, audit and role rules.                                                                                                              | ADR edit                     |
| P1-3 | ADR-002                     | Actor-aware transition conditions (segregation of duties) change the transition guard sequence and have no ADR. The spec is still marked in-progress while code and migration 0145 exist.                                                                                                                                                                                                                                                  | `docs/specs/segregation-of-duties.md`, `0145_admin_audit_log_transition_conditions_action.sql`, `condition-evaluator.test.ts`.                                                                                                              | Amend ADR-002 (guard sequence) or write a short new ADR; update the spec status.                                                                                                                                                                           | ADR edit                     |
| P1-4 | ADR-001, ADR-015            | `workflow_events` grants (0147, 0148) and retention classes shipped. ADR-001's own addendum still describes the older exclusion model, and ADR-015's retention text predates the class split.                                                                                                                                                                                                                                              | `docs/specs/event-log-protection.md` ("Implemented, migration 0147"), `docs/specs/retention-classes.md` ("Implemented").                                                                                                                    | Add an amendment to each pointing at the two specs, stating what `app_user` may now do to events and which classes the sweep keeps.                                                                                                                        | ADR edit                     |
| P1-5 | ADR-001                     | The per-table analytics table was thought to omit ~13 granted tables. **Corrected:** only 7 relations are granted (measured through migration 0171). The 13 `-- analytics: included` annotations are creation-time intent that migration 0113 withdrew. The real gaps are columns and objects: `reporting_priority`, the withheld `severity`, `remark` and `origin_*`, the `reporting_instances` view and the `reporting_own_rows` policy. | Measured with `has_column_privilege`                                                                                                                                                                                                        | Amendment 1 to ADR-001 (done in this PR); ticket T4 reconciles annotations with grants                                                                                                                                                                     | ADR edit + ticket            |
| P1-6 | ADR-006, ADR-021, CLAUDE.md | ADR-006 says both "for now" (Decision 3) and "permanent" (WA-01); CLAUDE.md, ADR-018 and ADR-021 say "v1 gap". **Corrected:** ADR-021 OQ-11 is not waiting on an ADR-006 edit (#703 is closed and ADR-006 already says PR #179). ADR-006 Decision 6 still calls #168 unresolved, but it was fixed by PR #172.                                                                                                                              | ADR-006 lines 93 to 181, #168, #703                                                                                                                                                                                                         | Amendment 1 to ADR-006 (done); ADR-021 OQ-11 marked resolved (done); CLAUDE.md wording is a follow-up                                                                                                                                                      | ADR edit                     |
| P1-7 | ADR-025 (PR #1230)          | Consent, including the phone number, is stored in `tenants.config`. Decision 6 rejects that same blob for credentials because it is "read on many request paths". A phone number is personal data, and read-modify-write on one JSON blob can lose concurrent updates.                                                                                                                                                                     | `adr025wa` Decisions 4 and 6.                                                                                                                                                                                                               | Ask the authors to justify or move consent to a dedicated tenant table (RLS, purge and erasure coverage, analytics annotation `excluded`).                                                                                                                 | PR comment                   |
| P1-8 | all                         | There is no ADR index, so numbers, status and amendments cannot be seen in one place, and the 025 collision was possible.                                                                                                                                                                                                                                                                                                                  | `ls docs/decisions` shows only ADR files; README says "25 as of this writing".                                                                                                                                                              | Add `docs/decisions/README.md`: number, title, status, amended-by, next free number, and a rule to claim a number in the issue first.                                                                                                                      | ADR edit + ticket            |

---

## 3. P2: status and "what to do next" text is stale

| #    | ADR                    | Finding                                                                                                                                                                                                                                                   | Change                                                                                                         | Kind     |
| ---- | ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | -------- |
| P2-1 | ADR-022                | "Proposed", but provisioning, reset, delete, branding and the platform-admin routes are all shipped (`apps/worker/src/sandbox-*`, `apps/api/src/routes/platform-admin/`).                                                                                 | Accept, with the demo-pack amendment (section 5) folded in first, since the amendment touches its trust model. | decision |
| P2-2 | ADR-024                | "Proposed" although approved 2026-10-26 and shipped (11 locale folders, `locale-completeness.test.ts`). It cites `scripts/check-entry-size.mjs`, which does not exist.                                                                                    | Mark Accepted; correct or remove the script reference.                                                         | ADR edit |
| P2-3 | ADR-020, ADR-021       | "Draft for peer review". ADR-021 says Decisions 1 to 7 shipped; ADR-020 had its first application in #680. ADR-020 cites `ModuleService.seedRegistry()`, which no longer exists (removed by ADR-005 Amendment 1, #1079).                                  | Decide acceptance. Fix the ADR-020 reference. Answer ADR-021 OQ-9 and OQ-10 or open issues for them.           | decision |
| P2-4 | ADR-005 Amendment 1    | Says the implementation PR for #1079 will settle its open questions; #1079 is closed and the answers are not recorded.                                                                                                                                    | Record the answers.                                                                                            | ADR edit |
| P2-5 | ADR-013, 014, 016, 017 | Accepted ADRs still carry "this draft should be reviewed and formally accepted", "create GitHub issues" or "begin Phase 1 once accepted" in their implementation-status block. ADR-008, 009, 010 and 015 have the same pattern but were not read in full. | Replace with a dated "shipped in" list (PR numbers), or delete the block.                                      | ADR edit |
| P2-6 | ADR-007                | Names the migration `00XX_rls_workflow_config_tables.sql`; it shipped as 0037.                                                                                                                                                                            | Use the real name.                                                                                             | ADR edit |
| P2-7 | ADR-009, ADR-012       | Dead references: `docs/roadmap.md`, `docs/specs/api-request-observability.md`, `docs/third-party-api-enablement-phases.md`.                                                                                                                               | Repoint or remove.                                                                                             | ADR edit |
| P2-8 | all                    | Two words for the same state: "Draft for peer review" (018, 020, 021) and "Proposed" (022 to 025).                                                                                                                                                        | One vocabulary: Proposed, Accepted, Superseded; "draft" is a PR state, not an ADR status.                      | ADR edit |
| P2-9 | ADR-001 to 006, 019    | Older ADRs do not point forward to the ADRs that amend or depend on them (for example ADR-001 does not list 019, 022 or 023; ADR-004 does not list 005 or 020; ADR-006 does not list 007 or 021).                                                         | Add "Amended by" and "Related to" lines. Low value alone, so do it while editing for P1.                       | ADR edit |

---

## 4. P2: open questions that have sat unowned

These carry "Still open" or "Accepted default" with no owner or revisit trigger. Triage each as
closed, owned with a trigger, or tracked by an existing issue. Several are already effectively
decided elsewhere.

| ADR                                  | Question                                                                                 | Suggested disposition                                                                                                          |
| ------------------------------------ | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 001 MT-01                            | Erasure SLA of 30 days                                                                   | De facto adopted: ADR-015 purge default and ADR-019 criterion 8 both use 30 days. Close as accepted policy with a named owner. |
| 001 MT-03                            | Pool and `ts_rank` thresholds                                                            | Owned by #296 and #1019 (load tests). Link them.                                                                               |
| 001 MT-04, 002 WE-01, 004 CF-03      | Entity-type and workflow versioning                                                      | One decision. #778 already lists it. CF-03 is resolved for module seeds only.                                                  |
| 002 WE-06                            | Parallel approval quorum                                                                 | Off-limits, tracked by #65. Say so in the ADR.                                                                                 |
| 002 WE-04, WE-07                     | Operator-set ownership; cyclic graphs                                                    | Owner and trigger, or "won't do".                                                                                              |
| 003 EV-01 to EV-05                   | Type change, field-delete references, null vs failure, field cap, cross-field validators | EV-03 is now a live defect (P1-1). EV-02 and EV-04 need tickets.                                                               |
| 004 CF-02                            | Uninstall leaves module data                                                             | Ticket or documented behaviour.                                                                                                |
| 009 OQ-5, 010 OQ-5                   | WhatsApp token health; aggregate caps                                                    | Trigger-based. Mark as such.                                                                                                   |
| 011 OQ-1 to OQ-3                     | Plugin remote allowlist; SDK deprecation; down migrations                                | Tied to #644 and the marketplace trigger. Link.                                                                                |
| 012 OQ-1 to OQ-3                     | Key-expiry notice; partner rate ceiling; access-log retention policy                     | ADR-012 itself records that the expiry response header it described does not exist. Ticket.                                    |
| 014 OQ-1, 016 OQ-1, 017 OQ-1 to OQ-3 | Latency target; per-service on-call; system user; auto-pause; inline next-fires          | "Accepted default" with no trigger. Add one line each.                                                                         |
| 018 OQ-6                             | Provider data-use terms                                                                  | Stays open until 3C starts.                                                                                                    |
| 019 OQ-3 to OQ-5                     | Superset backups and cache; role re-check at mint; SSO logout                            | Linked to #728 and the Stage 2 gate. Fine.                                                                                     |

---

## 5. Decisions made or needed that no ADR records

| #   | Topic                                                 | Why an ADR (or amendment)                                                                                                                                                                                                                                          | Proposed home                                               |
| --- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------- |
| N-1 | Guarded state override                                | P1-2                                                                                                                                                                                                                                                               | Amend ADR-002                                               |
| N-2 | Segregation of duties                                 | P1-3                                                                                                                                                                                                                                                               | Amend ADR-002                                               |
| N-3 | Workflow and entity-type versioning                   | Open in three ADRs; #778                                                                                                                                                                                                                                           | New ADR (owner decides build vs. not build first)           |
| N-4 | Source model and edition split                        | #778; owner-held notes                                                                                                                                                                                                                                             | New ADR, owner-authored                                     |
| N-5 | Demo packs and sandbox pack selection                 | Packs write through the engine, then shift history dates with direct UPDATEs on sandbox tenants; pack selection on create and reset adds columns and widens the platform-admin DTO; persona accounts are authorized as agents. This touches ADR-022's trust model. | Amend ADR-022 before acceptance                             |
| N-6 | Line-items field                                      | New field type, DB check, shared evaluator package, row-level concurrency guard, new 4xx codes                                                                                                                                                                     | ADR-026 (draft exists; renumber; add ADR-003 amendment)     |
| N-7 | Reporting over item lines                             | Keeps ADR-019's "no `fields` for analytics" rule while allowing item reports                                                                                                                                                                                       | ADR-027 (draft exists; renumber)                            |
| N-8 | Org directory (Zitadel metadata importer, tree, sync) | Identity data and sync trust; only a spec today                                                                                                                                                                                                                    | Optional short ADR; owner call                              |
| N-9 | Module upgrade workflow                               | ADR-004 CF-03 and CF-04 are answered inline, but the spec is still a draft                                                                                                                                                                                         | Promote CF-03 and CF-04 to an amendment, or accept the spec |

---

## 6. The new proposals

### ADR-025 (WhatsApp alerts, PR #1230)

Sound structure (threat table, per-organisation credentials, three-level switches). Comments to
raise on the PR:

1. P1-7: consent and number in `tenants.config`.
2. It depends on ADR-023, which is Proposed and whose startup loader does not exist yet
   (`packages/secrets/src` has client, OpenBao and Transit only). The production-off flag covers
   this, but the implementation plan should gate on #911 explicitly.
3. The new `tenant_messaging_credentials` table needs an `-- analytics: excluded` annotation, an
   entry in the tenant purge list, and a fixture row in the purge and erasure coverage tests. The
   plan lists RLS and erasure but not these.
4. ADR-016 defers SMS/WhatsApp delivery and #570 T29 holds it; record the relationship in ADR-016.
5. OQ-1 and OQ-2 must be decided before acceptance (the ADR says so itself).

### Line-items ADR (renumber to ADR-026)

- Add ADR-003 (field types and the type check), ADR-006/021 (reserved `__` keys), ADR-012 (partner
  API payloads) and ADR-015 (erasure and retention) to its "Related to".
- Resolve P1-1 in the same PR: the closed arithmetic grammar is the replacement for formulas.
- Coordinate its new table-free storage with ADR-025's choice of a table (P1-7) so the platform has
  one story for "small structured data on a record".

### Reporting ADR (renumber to ADR-027)

- Add the purge-list and erasure-guard requirement as an explicit phase gate (already in Decision 6).
- State that it builds only after ADR-026 phases 1 and 2.

---

## 7. Proposed ADR PR (one PR, docs only, branch off `main`)

Needs your go-ahead, and a human to apply the edits: `docs/decisions/` is off-limits to me by project
rule, and the edit hook will block it unless you enable the override for this task.

1. `docs/decisions/README.md` (index, numbering rule, status vocabulary).
2. Amendments: ADR-001 (P1-4, P1-5), ADR-002 (P1-2, P1-3, WE-02), ADR-003 (formula, P1-1), ADR-004
   (hatch 1, P1-1; CF answers), ADR-005 (P2-4), ADR-006 (P1-6), ADR-007 (P2-6), ADR-009 and 012
   (P2-7), ADR-013/014/016/017 and the others in P2-5 (status blocks), ADR-020 (P2-3 reference),
   ADR-022 (N-5, then Accepted), ADR-024 (Accepted).
3. New: `ADR-026-line-items-field.md`, `ADR-027-line-items-reporting-projection.md`.
4. Open-question triage (section 4) applied as one-line dispositions.
5. Update CLAUDE.md table and `README.md` counts. (CLAUDE.md is a human-owned file.)

Needs owner decisions first: P1-1 (formula route), P1-6 (framing), P2-1 and P2-3 (acceptance),
N-3, N-4 (whether to write now).

---

## 8. Proposed tickets (not yet filed)

Assumption: "fix older PRs" means fix code and docs that diverge from the older ADRs.

| #   | Title                                                                                                            | Source          |
| --- | ---------------------------------------------------------------------------------------------------------------- | --------------- |
| T1  | Formula fields return null (isolated-vm absent): hide from the picker now, replace with closed-grammar evaluator | P1-1            |
| T2  | Distinguish formula failure from null (EV-03)                                                                    | ADR-003         |
| T3  | Block deleting a field referenced by rules, formulas or conditions (EV-02)                                       | ADR-003         |
| T4  | Generate the analytics grant table from the database and check it in CI                                          | P1-5            |
| T5  | Drift check for ADRs: cited paths and migrations exist (CI step; workflow edit is human)                         | P2-6, P2-7      |
| T6  | Module uninstall leaves data: decide and document or fix (CF-02)                                                 | ADR-004         |
| T7  | Key-expiry notice to application owners (ADR-012 OQ-1)                                                           | ADR-012         |
| T8  | Cap or alert on workflow config sizes: field count cap (EV-04)                                                   | ADR-003         |
| T9  | Cycle check on workflow transition graphs (WE-07)                                                                | ADR-002         |
| T10 | Retention for `automation_executions` (MT-05 remainder)                                                          | ADR-001         |
| T11 | Line-items field: engine and package (phase 1), editor (phase 2), stockist pack (phase 3)                        | ADR-026         |
| T12 | Reporting projection: one tracking issue, blocked until the first report is requested                            | ADR-027         |
| T13 | Demo packs: sandbox pack selection and reset re-apply                                                            | ADR-022 amend   |
| T14 | Board shows only the oldest 50 records                                                                           | pending finding |
| T15 | WhatsApp ADR gates: purge, annotation, ADR-023 loader                                                            | #1230 review    |

T2, T3, T8, T9, T10 and T6 come from open-question text dated 2026-08-24 to 2026-09-28. Each
must be re-verified against `main` before filing.

---

## 9. Outcome: what the ADR pull request does

Applied on branch `docs/PLAT-adr-review-and-new-adrs`:

| Item       | Result                                                                                                                                                                              |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P1-1       | ADR-003 Amendment 1 (formulas use the closed grammar; `isolated-vm` not adopted) and ADR-004 Amendment 1 (`script` action withdrawn). Owner chose the closed grammar on 2026-12-08. |
| P1-2, P1-3 | ADR-002 Amendment 1 (guarded override, actor-aware conditions).                                                                                                                     |
| P1-4, P1-5 | ADR-001 Amendment 1 (measured grants, event-log protection).                                                                                                                        |
| P1-6       | ADR-006 Amendment 1; ADR-021 OQ-11 resolved.                                                                                                                                        |
| P1-7       | A comment on PR #1230, not an edit here.                                                                                                                                            |
| P1-8       | `docs/decisions/README.md` index, numbering and status rules.                                                                                                                       |
| P2-1       | ADR-022 Accepted, with Amendment 1 (demo packs) and Decision 7 marked implemented.                                                                                                  |
| P2-2       | ADR-024 Accepted; the missing script reference reworded.                                                                                                                            |
| P2-3       | ADR-018, 020 and 021 relabelled Proposed. ADR-020's removed `seedRegistry` reference fixed. Acceptance left to the owner.                                                           |
| P2-4       | ADR-005 recorded answers (from #1151).                                                                                                                                              |
| P2-5       | A historical-status note on the implementation blocks of ADR-008 to 017; items 013, 014, 016 and 017 marked done where verified.                                                    |
| P2-6, P2-7 | ADR-007 migration name; dead references in ADR-009 and ADR-012.                                                                                                                     |
| N-3        | ADR-028, workflow and entity-type versioning (Proposed).                                                                                                                            |
| N-6, N-7   | ADR-026 and ADR-027 (renumbered from the drafts).                                                                                                                                   |
| N-8        | ADR-029, org directory (Proposed).                                                                                                                                                  |
| N-4        | **Not written.** #778 says the detail is held in the maintainers' local notes. A tracked ADR would pull it into the repository, which is the owner's call.                          |
| N-5        | In ADR-022 Amendment 1.                                                                                                                                                             |
| N-9        | A note in ADR-004 Amendment 1: the CF-03 version table does not exist; #673 is closed.                                                                                              |

Not done in this PR (and why): the open-question triage of section 4 beyond the cases above, since each disposition needs an owner decision; the root README's ADR count, which PR #1230 also edits; and the `docs/specs/line-items-field.md` spec, which links to the demo-packs spec and lands with that pull request.

Also done after review: the CLAUDE.md "Read before touching" table moved into `docs/decisions/README.md` ("Read when touching"), and CLAUDE.md now points there. PR #1230 edits the same CLAUDE.md rows, so whichever merges second resolves that one conflict by dropping its CLAUDE.md row and adding the ADR to the index table instead. The Current focus section is unchanged because the agent rules, the `openwind-loop` skill, the session-start hook and the root README refer to it by name.

Also added: a status-update paragraph under the open-questions tables of ADR-001 to 004, pointing at the amendments and at ADR-028 so those questions no longer read as unresolved.

New things this PR found while applying it:

- ADR-022 Decision 7 said the platform audit log was not implemented; it is (migration 0141).
- ADR-004's CF-03 version table was decided but never built, and #673 is closed.
- Workflow-definition edits are only partly audited (ADR-028 Decision 3 closes this).

---

## 10. Response to the review of #1245 (PrabhuVijit, 2026-12-08)

| Finding                                                   | Response                                                                                                                                                                                                                                                                                                                                                                                                                |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M1: decisions would become Accepted by a reviewer merging | The amendments that carry new decisions are now **Proposed inside their ADR**: ADR-002 (the WE-04 process only), ADR-003, ADR-004 and ADR-022 Amendment 1. ADR-001 and ADR-006 amendments are labelled recorded facts. The owner accepted ADR-022's base text (Decisions 1 to 10) and ADR-024 on 2026-12-08; that decision is recorded in a comment on #1245 and in the index.                                          |
| G1: CLAUDE.md no longer carries the security rows         | A compact seven-row table is back in CLAUDE.md; the full map stays in the index.                                                                                                                                                                                                                                                                                                                                        |
| G2: the formula defect needs an issue                     | Filed as #1246 and linked from ADR-003 Amendment 1.                                                                                                                                                                                                                                                                                                                                                                     |
| G3: index links to files not on `main`                    | ADR-025 merged first (#1230), so its link resolves. ADR-026 and the ADR-022 amendment say the demo-packs specs land with that PR.                                                                                                                                                                                                                                                                                       |
| S1: show the next free number                             | The index states **030**.                                                                                                                                                                                                                                                                                                                                                                                               |
| S2: ADR-021 diff is mostly whitespace                     | Yes. ADR-021's change is the status label (Draft to Proposed) and the OQ-11 resolution note; the rest is table re-padding by Prettier.                                                                                                                                                                                                                                                                                  |
| S3: verification status of the amendments                 | Re-verified on 2026-12-08: ADR-003 (isolated-vm not declared, UI offers formula, no module uses it), ADR-004 (no `script` type in the action schema; no `tenant_module_versions` in migrations), ADR-006 (#168 fixed by PR #172, #703 closed, ADR-007 migration 0037). ADR-005's answers are recorded from the description of PR #1151, not from code. ADR-026 to 029 are Proposed and carry their own evidence tables. |
| Security note                                             | ADR-022 Amendment 1 now requires `/security-review` on implementation and a code guard to `is_sandbox` tenants for the history-shift UPDATE (#1261).                                                                                                                                                                                                                                                                    |

## 11. Response to the follow-up comment on #1245 (PrabhuVijit, 2026-12-08)

| Point                                               | Response                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1a, 1c: ADR-027 consumers                           | Decision 7 now names the first consumer (embedded Superset, ADR-019 Stage 1, with provisioned datasets over `reporting_line_items_v`), puts SQL Lab and any client that gives users SQL out of scope until ADR-019's Stage 2 gate, and Decision 8's trigger is the first request for an embedded report.                                                                                                                                                                       |
| 1b: session settings and fail-closed                | A gap in the first draft. Decision 5 now requires the two policies every analytics-readable table has (`reporting_tenant_binding` through `reporting_bound_tenant()`, migration 0128, and `reporting_own_rows`), says an unverified session sees no rows, that an absent scope means the verified tenant's own rows (ADR-019 Decision 6), and that a non-Superset client needs the same stamping and signature or no access. The migration must prove it with isolation tests. |
| 1d: in-app reports                                  | One paragraph in Decision 7: an engine read path with the application role, an explicit `tenant_id` filter and parent-derived visibility in code; not decided here.                                                                                                                                                                                                                                                                                                            |
| ADR-026 Q1 to Q3 provenance                         | They were answered by the owner in the working session on 2026-12-08, not on GitHub. They are now cited as "recorded on PR #1245", with the owner's comment on that PR as the record. ADR-026 stays Proposed. Q4 to Q8 remain recommendations.                                                                                                                                                                                                                                 |
| ADR-026 Q8                                          | Now points at ADR-027.                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ADR-002 WE-04                                       | The vague "a human confirms" sentence is replaced: the owner accepts by a recorded decision or by changing the amendment's status.                                                                                                                                                                                                                                                                                                                                             |
| ADR-003 and ADR-028                                 | ADR-003 now says EV-01 and EV-02 stay open if ADR-028 is not accepted.                                                                                                                                                                                                                                                                                                                                                                                                         |
| CF-03 and ADR-028 Q2                                | Both point at #1253.                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ADR-005 deferrals                                   | Filed as #1266 (worker credential) and #1267 (compose `migrate` service), linked from the ADR.                                                                                                                                                                                                                                                                                                                                                                                 |
| ADR-029 Q1 and Q2                                   | Follow-ups, tracked by #1262. The dependency rule in CLAUDE.md is enforced by ESLint, so it changes with the boundary rule, not before.                                                                                                                                                                                                                                                                                                                                        |
| ADR-021 OQ-10                                       | Filed as #1268 and linked. OQ-9 is still pending the private review.                                                                                                                                                                                                                                                                                                                                                                                                           |
| ADR-018, 020, 021 and ADR-026 to 028 open questions | Tracked by #1264.                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

## 12. Second review round on #1245 (PrabhuVijit, 17:06 IST)

The second review was written against the unchanged head `fa792b78`, before the follow-up commit. It asked for: every amendment's "takes effect when a human reviewer merges it" line replaced (done: facts-only amendments say "Recorded fact (owner, 2026-12-08, comment on PR #1245)", the others say Proposed until the owner accepts them), ADR-022's status line scoped to Decisions 1 to 10 (done), the owner decision referenced from the repository (done: the "Owner decisions recorded" table in `docs/decisions/README.md`), the compact security table in CLAUDE.md (done; CLAUDE.md is not code-owner-protected, so this matters), the formula defect linked (#1246), and the ADR-026 Q1 to Q3 source (an owner comment on #1245). The next free ADR number (030) is on line 10 of the index.

## 13. Approval round (PrabhuVijit, round 3) and its two suggestions

Approved on head `6ff353a5` with no blockers. Two non-blocking suggestions were taken before merging: R3-S1, the ADR-006 gap-1 row is now labelled as a reading recorded by the owner, not a recorded fact (gaps 2 and 3 stay facts), and the instruction that other ADRs "should say accepted limitation" was removed; R3-S2, rows for ADR-009 and ADR-012 were added to the security table in `CLAUDE.md`.

## 14. Acceptance of the four Proposed amendments (owner, 2026-12-08)

After #1245 merged, the owner accepted the amendments one by one ([comment on #1245](https://github.com/TinyPhi/OpenWind/pull/1245#issuecomment-7516558578)):

| Amendment           | Decision                                                                                                                                                            |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ADR-002 Amendment 1 | The WE-04 process, accepted as written.                                                                                                                             |
| ADR-003 Amendment 1 | Accepted. Decisions 2 and 5 take effect now; decisions 1, 3 and 4 take effect when ADR-026 is accepted.                                                             |
| ADR-004 Amendment 1 | Accepted, with a fifth decision: ADR-009's `script` references describe a capability that was never built.                                                          |
| ADR-022 Amendment 1 | All six decisions accepted. `/security-review` is required at implementation (#1261), and the history-shift UPDATE must be guarded in code to `is_sandbox` tenants. |

ADR-026 to 029, ADR-018, 020, 021 and 023 were still Proposed at that point; section 15 records what changed next.

## 15. Acceptance of ADR-026, ADR-028 and ADR-021, and the answers it settled (owner, 2026-12-08)

At ticket triage the owner decided ([#1264 comment](https://github.com/TinyPhi/OpenWind/issues/1264#issuecomment-7518945712)):

| Item              | Decision                                                                                                                                                                                                                                                                                            |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ADR-026, 028, 021 | Accepted as written, so the recommendations in their open-question tables stand as decided. ADR-021's OQ-9 stays open until the private review outcome is recorded.                                                                                                                                 |
| ADR-027, ADR-020  | Stay Proposed. ADR-029, 018 and 023 were not part of this decision and also stay Proposed.                                                                                                                                                                                                          |
| ADR-001 MT-01     | 30 days is the policy for completing a tenant or user erasure.                                                                                                                                                                                                                                      |
| ADR-002 WE-07     | Refuse to switch a workflow back on when no final step is reachable; no check on creation, edits or records. Shipped in #1280.                                                                                                                                                                      |
| ADR-004 CF-02     | Uninstalling a module keeps its data. Review of #1282 showed the first wording was wrong: nothing but the catalogue and the sandbox reset reads the installed list, so automations keep running. The response and docs now say that. Pausing automations on uninstall would be a separate decision. |
| ADR-001 MT-05     | Automation execution history is deleted after 90 days, with the per-tenant override and hold (#1251).                                                                                                                                                                                               |

What this PR changed: the status lines of ADR-021, 026 and 028; the "pending acceptance" paragraphs in ADR-001 to 004 now say resolved; the open-question rows for MT-01, MT-04, MT-05, WE-01, WE-07, EV-01, EV-02 and CF-02; ADR-003 Amendment 1's decisions 1, 3 and 4 are now in effect; the index and its tables.

ADR-021's on-acceptance steps were then done on the owner's instruction: the design document is deleted (it stays in git history at `9192d9e9`), the tender spec points to the ADR, OQ-10 is done (#1273) and OQ-11 needed no edit. OQ-9 stays open.

Still for a human: ADR-012 OQ-1 (the expiry notice is built in #1284 and #1286) and the ADR-023 follow-ups (#1275 to #1279).
