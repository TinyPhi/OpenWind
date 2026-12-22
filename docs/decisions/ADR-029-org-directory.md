# ADR-029: Org Directory — A Read-Only, Tenant-Scoped Mirror of Reporting Lines From the Identity Provider

**Status:** Accepted (owner, 2026-12-21, as written). The directory shipped on 2026-09-30 to 10-01 (`docs/specs/org-directory.md`).
**Date:** 2026-12-08
**Deciders:** Engineering Lead and project owner (accepted 2026-12-21)
**Related to:** ADR-001 (tenancy, RLS), ADR-016 (teams as plain tables, not modules), ADR-015 (erasure, retention), `docs/specs/org-directory.md`
**Supersedes:** —
**Superseded by:** —

---

## Context

### Problem

OpenWind needs to know who reports to whom, to show an org chart and, later, to route approvals up a chain. The only source of that information is the identity provider, Zitadel, which holds `manager_id`, `department` and `title` as per-user metadata. Reading it live on every request would make the product depend on the provider's availability for an ordinary page, and would tie a business concept to a vendor.

The feature shipped (migrations 0129, 0130, 0134; `packages/org-directory`) from a spec with no ADR. It adds a new package, two tenant tables that mirror personal data from an external system, a scheduled sync and a trust boundary to the identity provider, so the decision belongs on record.

### What exists (verified 2026-12-08)

| Fact                                                                                                                                                                            | Where                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| Two tables, `org_employees` and `org_directory_sync_runs`, tenant-scoped and annotated `-- analytics: excluded` (name, email and title are personal data)                       | migration 0129, `packages/db/src/schema/org-directory.ts` |
| A plain package, not an entity-engine module, in the manner of teams and on-call                                                                                                | `packages/org-directory`, `docs/specs/org-directory.md`   |
| One importer boundary (`OrgSourceImporter`) is the only code that calls the provider; the Zitadel implementation reads three metadata keys: `manager_id`, `department`, `title` | spec §I, `zitadel-importer.ts`                            |
| Sync is automatic on first boot, every 24 hours and on admin request; one run per tenant at a time; a run replaces the tree atomically or changes nothing                       | spec §C, §V                                               |
| The package imports `@platform/auth`, `config`, `db`, `logger`; the CLAUDE.md dependency rule does not list it                                                                  | `packages/org-directory/package.json`, `CLAUDE.md`        |

---

## Decision

### Decision 1 — OpenWind holds a read-only mirror; the identity provider stays the source of truth

All edits to managers, departments and titles happen in Zitadel. OpenWind never writes back and has no manual edit path. A user who leaves or moves is corrected by the next sync.

### Decision 2 — The read path never depends on the provider

Reads (the chart page and the query interface) use only OpenWind's tables. Only the sync path calls the provider. An outage of the provider makes the chart stale, never unavailable, and the UI shows when the last successful sync ran.

### Decision 3 — One importer boundary

Only `OrgSourceImporter` implementations may call the provider. Replacing Zitadel, or adding a second source, means adding an implementation, not changing tree-building, storage or queries. A lint or dependency check keeps provider-specific imports out of the rest of the package.

### Decision 4 — The tree is always single-rooted, and a sync is all-or-nothing

Per tenant there is one root (the tenant's name). Every employee is reachable from it after a sync, including when a manager is missing, deleted or part of a cycle. A failed sync leaves the previous tree intact. Only one sync runs per tenant at a time (a session-scoped Postgres advisory lock, not a status column).

### Decision 5 — Personal data in the mirror follows the platform's privacy rules

The mirrored name, email and title are personal data of the tenant's employees. They are excluded from reporting, removed with the tenant (tenant purge) and removed or redacted when a user is erased (ADR-015). Metadata keys are an allow-list of three; nothing else is read from the provider.

### Decision 6 — Consumers go through the query interface

Other engines ask `getChainToRoot`, `getReportsByLevel` and `getOrgTree`; they do not read the tables. The first intended consumer is approval routing in the automation engine. When that consumer is built, the dependency rule gains `automation-engine → org-directory` and an ADR amendment states how an approver is resolved when the chain is missing or stale.

---

## Alternatives considered

**A1. Read from the provider on demand.** Rejected: ties an everyday page to a vendor's availability and rate limits.

**A2. Model reporting lines as an entity type with relations.** Rejected for now: the data is a mirror of an external source with its own sync semantics, and the entity engine would store it as editable records, inviting edits that the next sync overwrites.

**A3. Let admins edit the chart in OpenWind.** Rejected: two sources of truth.

---

## Consequences

### Positive

- The chart and later approval routing keep working when the provider is down.
- A provider change is one new importer.

### Costs

- Staleness of up to a day, plus the time to the next admin-triggered sync.
- Another table of employee personal data to purge and erase correctly.

### Risks

| Risk                                               | Mitigation                                                                                                 |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Stale or wrong chain used for an approval decision | The consumer ADR must define behaviour when the chain is missing or stale; until then nothing routes on it |
| Provider metadata is wrong or malicious            | Allow-listed keys only; a cycle or a missing manager cannot orphan nodes (Decision 4)                      |
| Provider credentials for the sync                  | Existing service-account pattern in `packages/auth`, covered by ADR-023                                    |

---

## Out of scope

Dotted-line or multiple managers; team or service nodes; manual edits; using the chart for authorization.

---

## Open questions for the human reviewer

| #   | Question                                                                               | Recommendation                                                                                                        |
| --- | -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| 1   | Add `org-directory` to the dependency rule in CLAUDE.md and the ESLint boundaries now. | Yes: `org-directory → db, auth, config, logger`.                                                                      |
| 2   | Do purge and erasure tests cover `org_employees`?                                      | `tenant-purge.ts` and `user-erasure.ts` both reference the table (verified 2026-12-08); confirm each path has a test. |
| 3   | Stale-chain behaviour for approvals.                                                   | Decide in the consumer's ADR amendment, not here.                                                                     |
