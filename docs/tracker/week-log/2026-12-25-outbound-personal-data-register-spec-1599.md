# 2026-12-25 — outbound personal-data register spec (#1599)

**Track:** 3A, integration contract T21 (part of #1505). Spec only; nothing built.

## Done

- New spec [outbound-personal-data-register](../../specs/outbound-personal-data-register.md), status draft: a
  code-owned category catalog (assignee email, evidence link and reference, write-back note); one versioned
  entry per flow (event subscription or write-back connector) with recipient, hosts, categories, purpose,
  receiver-keeps-copy, admin-set legal basis and transfer; writes atomic with the admin action or approval;
  a send-time coverage check at each attempt; a release that adds a category waits for the admin; admin-only
  read and CSV/JSON export, audited and formula-safe; RLS, grants, purge order, erasure of admin ids; §6.1
  processing category; STRIDE table and isolation tests.
- Draft ADR-015 note in `docs/specs/adr-015-register-note-draft.md` for a human to place (Q-9). No file in
  `docs/decisions/` was edited.

## Review

- `/spec-review` (one pass). Blockers fixed: a circular dependency on contract T7 (the register now ships the
  write and check operations that the event-subscriptions and write-back builds call); retired entries kept
  an FK that would block deleting a flow (kept a plain `flow_id`, FK cleared); purge order; the
  `event_subscriptions` FK belongs to that build; a self-contradicting `created_by` rule. Warnings fixed:
  several connector hosts, a testable "new data available" notice, a 409 on concurrent changes, no backfill.

## Found while writing

- The erasure user-column guard matches columns by name; a `retired_by` column would slip past it, so the
  spec names it `retired_by_user_id`.
- The API's CSV writer (`csv-stringify`) does not neutralise formulas; only the admin-ui handover CSV does.

## Open (owner)

- Q-1 legal basis optional; Q-2 null-and-record vs hold; Q-3 admin includes new categories; Q-4 keep retired
  versions; Q-5 no platform view; Q-6 person admins only; Q-7 automation webhook out of scope; Q-8 match
  outcome category; Q-9 ADR-015 note.
