# 2026-12-10 — sandbox role-grant guards and identity-cleanup operator (#1339)

Review follow-ups from the demo-pack and identity-cleanup PRs.

- **Role grant:** `ensureUserRoles` became `ensureSandboxUserRoles`. It refuses a non-sandbox tenant, and a user whose resource owner is not the tenant's organisation (read with `UserService/GetUserByID`), before any grant is made. Tests show each refusal makes no grant call; each guard was removed in turn to confirm a test fails.
- **Identity cleanup:** `--operator` is required, trimmed, at most 200 characters (`OPERATOR_REQUIRED`). A failed audit write after the organisation is gone is reported as `auditWritten: false`; the CLI prints what to record by hand and exits 1. Real-database tests cover the blank, over-long and audit-failure cases.
- **Not done:** organisations deleted before this change were audited under an operating-system user name; the onboarding doc now says to check each one in Zitadel. No data fix is attempted.
