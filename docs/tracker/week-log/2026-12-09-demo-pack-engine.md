# 2026-12-09 — Demo packs: the engine and CLI (spec T1 to T4, plus the verify tooling)

The owner asked for believable, vertical-shaped demo tenants without hand setup. The whole effort (spec, plan, engine, two packs, a phone audit) was built in one working tree; it ships as three pull requests: the admin-UI fixes it turned up, this engine, and the specs. The pack content stays out of this public repository, in a private one.

## Done

- **`apps/worker/src/demo-pack/`:** strict Zod schemas for the manifest and data plan; a loader that refuses symbolic links, oversized files and path traversal; a content lint (e-mail addresses, phone-looking numbers, a local `.denylist`, hard-coded UUIDs in config SQL); cross-reference validation; seeded-RNG expansion of the entity plan; the apply engine; verify; and the `demo:validate`, `demo:apply` and `demo:verify` CLI.
- **Apply** runs the config SQL, then one tenant transaction for personas, teams, services, on-call, entities and transitions (system actor, outbox rows marked delivered), schedule rules and automation rules. Teams, services, on-call windows, schedule rules and automation rules are matched by name, because sandbox reset does not remove them. It accepts only a sandbox tenant and refuses one that already holds the pack's records.
- **Verify** replays the pack's `verify.json` demo path as each persona's role inside a transaction that is rolled back; instance, event and outbox counts are the same before and after.
- **Pack SQL is trusted code, with two backstops.** Config SQL runs with the tenant's own database role and is the pack author's responsibility, like a module seed; the lint below is a mistake-catcher, not a sandbox. Two checks do not depend on the lint: after the config SQL, a statement in the same transaction fails it (and rolls it back) if the tenant setting or the database role changed; and the record-writing transaction re-reads `is_sandbox` and refuses to write if the tenant stopped being a sandbox since the first check.
- **Lint and loader hardening** (review rounds one and two): the lint runs over the whole file, so a `SET` or `set_config` of a tenant or role setting, a `DO` block or a `RESET` form is refused wherever it sits (checked against every existing module seed); a `webhook` action in a pack rule is refused. The loader opens each file with `O_NOFOLLOW` and checks the open handle, so a symbolic link, including one swapped in between check and read, is refused; a symbolic-linked `config/` or `data/` directory is refused too.
- `DEMO_PACKS_DIR` in `@platform/config`, `/demo-packs/` gitignored, root scripts, and a `docs/local-setup.md` section.

## Tests

- Unit: RNG, expansion, validation, lint, loader. Real Postgres (30): counts per state, references, dated history, delivered outbox, idempotent re-apply, determinism across tenants, refusals, and row-level-security isolation, the post-run guard (setting and role changes the lint did not see), and a sandbox flip while the config SQL runs. The suite builds its own packs in a temporary directory, so it needs none of the private content.
- config: 131 tests including the new setting; worker and config typecheck and lint clean.
- Can it fail: without the symbolic-link refusal, the loader test fails; without the non-empty-tenant refusal, the re-apply test fails; without the e-mail lint, two lint tests fail. Without the post-run guard the two guard tests fail; without the in-transaction sandbox re-check the flip test fails. Each file was restored byte-identical.

## Known gaps (carried from the work)

- The worker-versus-API contract test for teams and schedule rules (T27) is not written: `apps/worker` cannot import `apps/api`, and the reverse would break the same boundary. Apply reuses the API's validators (`TemplateSchema`, `validateScheduleRuleRefs`, `assertMinFireInterval`); drift in the plain inserts is a known risk.
- `--grant-roles` calls Zitadel's `authorizeUser`, which has not been run against a live Zitadel for an account that already holds a grant (the same class of gap as #915).
- `demo:verify` runs at the engine level (roles are simulated); it does not drive the admin UI.
- Sandbox create and reset integration (T8 to T13) and the rollup field stay blocked on human-written ADRs.
