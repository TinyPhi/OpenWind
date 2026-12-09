# 2026-12-08 — Demo packs: spec, plan, phases 1 and 2 (pack format, apply CLI, residential pack, verify)

Owner request: a way to put believable, vertical-shaped demo tenants in front of prospects without hand setup, starting with the housing/housekeeping business. Spec: [demo-packs](../../specs/demo-packs.md); plan: [demo-packs-tasks](../../specs/demo-packs-tasks.md).

## Done

- Spec and task plan, scoped to the housing business; spikes S1–S3 answered in the spec (history dating, role grant, role-to-screen map).
- `apps/worker/src/demo-pack/`: strict Zod schemas for the pack manifest and data plan; a loader that refuses symlinks, oversized files and path traversal; content lint (emails, phone-looking numbers, a local `.denylist`, hard-coded UUIDs in config SQL); cross-reference validation; seeded-RNG expansion of the entity plan; the apply engine; and the `demo:validate` / `demo:apply` CLI.
- Apply runs config SQL, then one tenant transaction for personas, teams, services, on-call, entities and transitions (system actor, outbox rows marked delivered), schedule rules and automation rules. Teams, services, on-call windows, schedule rules and automation rules are matched by name, because sandbox reset does not remove them.
- `DEMO_PACKS_DIR` in `@platform/config`; `/demo-packs/` gitignored; `docs/local-setup.md` section and env row.
- Tests: unit (RNG, expansion, validation, lint, loader) and a real-Postgres suite (counts per state, refs, dated history, delivered outbox, idempotent re-apply, determinism across tenants, refusals, row-level-security isolation).

## Security review follow-ups (same day)

`/security-review` found nothing at high confidence and listed three low-confidence notes. Review of the engine pull request then showed the first version over-claimed: a lint cannot make pack SQL safe. The settled position (2026-12-09): **pack SQL is trusted code**, written and reviewed by the pack author like a module seed. The lint is a mistake-catcher; two checks that do not depend on it back it up.

- the config SQL is followed, in the same transaction, by a statement that fails and rolls it back if the tenant setting or the database role changed;
- the record-writing transaction re-reads `is_sandbox` and refuses to write if the tenant stopped being a sandbox since the first check;
- the lint runs over the whole file and refuses role or session changes, `set_config`, `DO` blocks, schema changes, grants, copy and server-file reads (checked against every existing module seed);
- the loader opens each file with `O_NOFOLLOW` and checks the open handle, so a symbolic link, even one swapped in after the check, is refused; a symbolic-linked `config/` or `data/` directory is refused too;
- a `webhook` action in a pack automation rule is refused.

## Phase 2 (same day): residential pack and `demo:verify`

- `demo:verify <pack> --tenant <id>`: structural checks derived from the pack's own plan (records per state, teams, services, on-call windows, schedule rules, automation transitions, no undelivered outbox) plus the pack's `verify.json` demo path replayed as each persona's role. The scenario runs in a transaction that is rolled back; counts of instances, events and outbox rows are identical before and after. Verified to fail, naming the check, when a rule is paused, an on-call window lapses or an automation points at a missing transition. It stops at the first failing step so the report names the real fault.
- Plan format gained an optional `createdBy` persona, so a resident's requests appear in that resident's own view.
- The residential pack (kept in the gitignored `demo-packs/`, synthetic names only): two projects, 28 areas, 163 requests over 55 days (105 verified, 14 awaiting check, 16 in progress, 23 open, 2 escalated, 3 cancelled; 22 past due), repeat-offender areas, three teams with duty rosters, four services, five scheduled rounds (two set to fire 5 and 8 minutes after apply for the live moments), SLA clocks of 4, 8 and 2 hours with automatic escalation, ten personas, `DEMO.md` and `verify.json`.
- Proven on a scratch sandbox in a throwaway database through the real CLI: apply refused on a non-empty tenant, `--wipe` then apply (191 records, events not doubled), verify 27/27, exit 0.

## Phase 3 (same day): phone audit and fixes

- Built a local harness (kept in the gitignored `demo-packs/_tools/phone-audit/`): the real admin-ui in Chrome at 390×844 and 360×800 with touch emulation, the real API on port 4100, a fake identity provider, and a pack-applied scratch sandbox. Ran 13 screens across the resident, staff, supervisor, Operations Head and owner.
- Result: no screen overflows horizontally at either size. Undersized touch targets (7–20 per screen, the smallest 24px) are fixed for the request path by one touch-only stylesheet block in `apps/admin-ui/src/index.css`; afterwards 1–3 per screen remain, all the small avatar and refresh icons, whose hit area was enlarged invisibly.
- The audit also changed the pack, because it showed the demo script was wrong in three places: the create form needs title, due date and remark (not "title only"); the agent/admin board shows only the oldest 50 records (the pack now holds 42 requests so the board shows everything); and the dashboard is personal (escalations now go to the Operations Head and overdue work to the project managers so their own dashboards show real counts). `DEMO.md` and spec R12 were corrected.
- Persona binding was unstable across applies (it sorted accounts by e-mail, which sign-ins rewrite) and a re-apply collided with the old team memberships. Now bound by account creation order, and pack teams are emptied before re-adding; both covered by tests.
- Not done: a test on the real phone (S4 and the two rehearsals are the owner's), the platform gaps listed in `docs/reviews/pending-review-findings.md`, and anything under the on-screen keyboard.

## Stockist path: name, S2 and the flow-only pack (same day)

- Owner decisions: the module is `kit-consignment`; one case can use more than one kit (three kit slots on the case); billing is per case, with a monthly per-hospital statement a separate later need; used items are tracked from the stickers; and the table-of-rows field (S2) is the way to compute totals. Formula fields were found not to run in this repo (no `isolated-vm`), and a rollup alone does not fix entering used items; both are recorded in the demo-packs spec (N21 to N23). The field is specified in [line-items-field](../../specs/line-items-field.md) and waits on ADR-026 (Proposed, merged to main in #1245) being accepted by the owner.
- A flow-only `kit-consignment` pack (local, gitignored): 17 directory records, 5 kit models (12 to 90 pieces, import and local), 16 kits, 32 cases over eight weeks, 4 teams with a duty roster, SLA escalation for an uncollected call, and a replayable emergency-call-to-paid path. `demo:verify` passes 23/23. Used items and the billed amount are typed and labelled as temporary.
- Found while looking at the pack in the real UI, and fixed (admin-ui, `record-detail.tsx` and a new `entity-ref-value.tsx`): a reference field showed the raw record id (a hospital appeared as a UUID), a long-text field lost its line breaks, and a currency amount read "INR 46600". References now show the record's name (looked up once per id per page session), long text keeps its line breaks, and currency shows grouping and the symbol. This also fixes the housekeeping pack's area field. Three component tests added.
- The case create form puts the hospital, surgeon and kit fields on its "Other" tab, so an emergency call needs one extra tap; the demo guide says so.

## Decision: seeded history (spec N14, option D) — owner confirmed

After the engine creates and moves a record, the pack shifts its created, due and updated dates into the past (sandbox tenants only); the event log is append-only, so a pre-loaded request's History tab keeps the time it was loaded. The owner chose to accept that and asked for a notice instead of a rule: the History tab of a request whose first step is dated more than an hour after the request itself now shows a neutral amber notice ("Sample record: the steps below were recorded when this sample data was loaded, so their times may not match the dates above. Records you create yourself show exact times."). It is derived from the record's own dates, so it needs no marker, never shows on a record created live, and is covered by a unit test of the rule and two render tests. The pack's seeded step comments now read "Sample data" (they said "Seeded by demo pack"). The notice text is added to all 11 language files (the locale-completeness test requires identical keys); the ten non-English files carry the English text, as is the repository convention (no machine translation; the locale-completeness test stays green).

## Reporting over item lines (ADR-027)

The analytics role has no grant on `fields` (ADR-019 Decision 5, migration 0122), so a table of rows is invisible to reporting by design. A second ADR, [ADR-027](../../decisions/ADR-027-line-items-reporting-projection.md), records how to keep that and still answer margin, capital-out and item-mix questions: a derived `reporting_line_items` table written by the engine in the same transaction (computed columns cannot come from a trigger), opt-in per column, numbers, currency, enums and dates only, a parent-derived "my work only" policy, a rebuild job with a nightly drift check, and purge wiring from day one. It is built when the first report needs it. It needs a human to review and place it.

## Left alone / open

- Sandbox createSandbox and reset integration (T8–T13) and the rollup field (T5–T7) stay blocked on human-written ADRs.
- The worker-versus-API contract test for teams and schedule rules (T27) is not written: apps/worker cannot import apps/api and the reverse would break the same boundary. The apply path reuses the API's own validators (`TemplateSchema`, `validateScheduleRuleRefs`, `assertMinFireInterval`); drift in the plain inserts is a known risk.
- `--grant-roles` calls Zitadel's `authorizeUser`, which has not been run against a live Zitadel for an account that already holds a grant (same class of gap as #915).
- The two rehearsals and the real-phone check (T21, S4) are the owner's. The pack has not yet been applied to a real sandbox with real Zitadel accounts, so persona sign-in and `--grant-roles` are still untested live.
- `demo:verify` runs at the engine level (roles are simulated); it does not drive the admin UI.

## Update 2026-12-09: where this work landed

- The whole effort was built in one working tree and shipped as three pull requests: the admin-UI fixes it turned up (#1297), the engine and CLI (#1298), and this one (the specs, the plan and the tracker rows).
- **The packs are not in this repository.** The repository is public (AGPL-3.0) and a pack is sales material (customer-shaped data and a per-prospect demo script), so the content lives in a private repository, `TinyPhi/openwind-demo-packs`, cloned into the gitignored `demo-packs/` folder. Promoting a generic sample into this repository stays a separate task (T22, after ADR-020).
- Task statuses brought up to date: ADR-026 and ADR-022 Amendment 1 were accepted on 2026-12-08, so T0a and T0b are done, the rollup tasks (T5 to T7) are superseded by the line-items field, and the sandbox create and reset work (T8 to T13) is tracked in #1261. The kit-consignment pack exists in its flow-only form (T14, T16); its item table waits for #1259.
- `scripts/adr-reference-allowlist.json` (#1290) lists `docs/specs/demo-packs.md` and `docs/specs/line-items-field.md` as planned files; whichever of that and this merges second removes those two entries.
