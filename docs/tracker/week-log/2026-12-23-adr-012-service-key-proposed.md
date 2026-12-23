## 2026-12-23 — ADR-012 Amendment 1 proposed: an in-tenant service key

**Session type:** Docs
**PR:** the one that carries this file
**Branch:** `docs/adr-012-service-key`

At the owner's instruction, a Proposed Amendment 1 to ADR-012 was drafted for the in-tenant service key the
owner decided on 2026-12-23. Acceptance stays with the owner.

### Done

- Amendment 1: ten decisions (S1 to S10) covering how a service is identified, named in the audit,
  scoped, rotated, rate-limited and erased, and three open questions with an owner and a trigger.
- The README's waiting row and the deferred-decisions note in ADR-012 now point at it.

### Good to know

- Rotation inserts a new key row with a new id, so the key's own actor id cannot be the creator of a
  service's tickets. The amendment gives the service its own stable id (S2).
- Third-party access is by creator, assignee or `__accessUsers` only, because the acting person holds no
  roles. A service reads back only what it created.
- The Access Log is filtered on actor type `api_key`, so a new `service` actor type would not appear on the
  screen unless the filter is widened (S4).
- The expiry notice goes to the person who created the key, not to a contact address; S7 adds the service
  contact. The three-month expiry applies to every action-scoped key today.
- The build touches auth and the audit log, so `/security-review` is required there.

### Verification

- `prettier --check` and `pnpm check-adr-references`: pass. The facts above were checked in
  `packages/auth/src/dual-identity.ts`, `apps/api/src/routes/api-keys/`, `apps/api/src/routes/third-party/`,
  `apps/api/src/services/user-erasure.ts` and `apps/api/src/lib/misuse-alerts.ts`. Docs only, so no
  typecheck, lint or tests.
