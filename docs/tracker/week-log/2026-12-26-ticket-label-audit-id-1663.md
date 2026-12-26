# 2026-12-26 — ticket labels can be added and removed again (#1663)

**Track:** none (bug fix).

## Done

- `create-label.ts` and `delete-label.ts` write the ticket id as the audit entry's `resourceId`. Before, they
  wrote `<ticket id>:<label id>`, which `admin_audit_log.resource_id` (`uuid`) refuses.
- New route test against a real database in `ticket-labels.isolation.test.ts`: it adds and removes a label, reads
  both audit entries back, and checks that another tenant is refused. The unit tests mock the audit writer, so
  they could not find this.

## Not done

- No backfill: a failed request saved nothing, so there are no wrong rows to correct.
