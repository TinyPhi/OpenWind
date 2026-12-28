## 2026-12-26 — 3A: Integration Contract Phases 5 & 6 design and T15 security review (#1611, #1612)

**Session type:** Design & pre-spec security review (docs only; no code implementation)
**PR:** Not opened yet (waiting on human review)
**Branch:** `feat/PLAT-1611-contract-phase5-6`

Completed the pre-spec `/security-review` and design drafts for Integration Contract Phases 5 & 6, keeping all application code blocked on T14 (`#1609`) and its upstream chain (T3–T6, T21, T7/`#1237`, T10, T13):

- **T15 (`#1611`) pre-spec security review:** Added `docs/reviews/inbound-email-security-review-1611.md` before writing any spec text, covering trust boundaries, assets, STRIDE abuse cases, two-layer tenant isolation/RLS, ADR-012 service-key and `source_slug` rules, GDPR erasure/retention, performance indexes, lock safety, and test requirements.
- **T15 (`#1611`) draft spec:** Added `docs/specs/inbound-email.md`. Enforces that free-text email replies never trigger approvals or deciding transitions; approvals use a SHA-256 hashed, single-use, expiring confirm link whose `GET` preview never mutates state and whose `POST` requires a signed-in Zitadel session matching `recipient_user_id` plus `source_version` binding (`409 SOURCE_CHANGED`).
- **T16 (`#1612`) draft spec:** Added `docs/specs/sheet-csv-import.md`. Admin-only (`requireRole("admin")`) CSV and `.xlsx` (`exceljs`) import with macro rejection, formula-injection neutralization, ClamAV scanning via `@platform/files`, dry-run validation, and chunked BullMQ processing reusing T14's declarative mapping, `source_slug`, revision ordering, and health reporting.
- **Index & tracker:** Updated `docs/specs/README.md` and the 3A row in `docs/tracker/roadmap-tracker.md`.
- **Deliberately not done:** No migrations, API routes, worker code, UI code, or `changelog.d/` fragment (no user-facing behavior changed). Off-limits items untouched (`#65`, `docs/decisions/`, `#4`).
