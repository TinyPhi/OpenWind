# 2026-12-26 — outbound personal-data register: owner sign-off (#1599)

**Track:** 3A, integration contract T21 (part of #1505). Spec text only, in PR #1649.

## Done

- The owner (PrabhuVijit) decided Q-1 to Q-10 of
  [outbound-personal-data-register](../../specs/outbound-personal-data-register.md), all as proposed, and approved the
  spec: status `approved`, RG1 done.
- Q-7: filed #1652 to decide whether the automation `webhook` action needs a register entry.
- Q-9: the owner placed the ADR-015 note on the register from an agent-prepared patch (agents do not edit
  `docs/decisions/`). The draft `docs/specs/adr-015-register-note-draft.md` is deleted.

## abmish review (05:28) fixes

- Erasure under the grants: `app_user` gets UPDATE on `created_by`, with an identity-guard trigger copied from migration
  0147 that lets `created_by` and `retired_by` change only to `[REDACTED]` from a `user`-kind value, on active and
  retired rows (R7, R8, V2, RG2, grants test).
- "Include" has routes: `GET …/notices` and `POST …/notices/:noticeId/include`, admin role only, 404 across tenants, 409
  on a concurrent change. A flow with no entry whose event types first gain a category gets a notice, and "include"
  writes its first entry (R3, §I, RG5, RG6, notices test). No owner decision changed: both follow Q-3 and V5.

## Re-review (07:08) S-1

- The spec says "redacts" (`[REDACTED]`, no pseudonym kept) for the register's actor columns, not "pseudonymises". The
  same word in the ADR-015 note is the owner's to change; a patch is ready for them.

## Next

- abmish re-reviews PR #1649.
- The build (RG2 to RG7) waits for a sign-off to start; it comes before contract T7 (#1604) and T10 (#1606).
