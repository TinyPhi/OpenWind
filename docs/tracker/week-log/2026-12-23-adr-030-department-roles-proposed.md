## 2026-12-23 — ADR-030 proposed: department roles and the module manifest

**Session type:** Docs
**PR:** the one that carries this file
**Branch:** `docs/adr-030-department-roles`
**Tracking issue:** #1463 (number 030 claimed there before drafting)

At the owner's instruction, ADR-030 was drafted as Proposed. It answers what the owner's 2026-12-23
decision on department roles left open. Acceptance stays with the owner.

### Done

- ADR-030: seven decisions and three open questions. Roles are created in the identity provider, not in
  OpenWind; a transition may name only roles the project defines; an admin screen lists the roles in use with
  a status; installing a module is not blocked by missing roles; no module manifest yet; and a rule for where
  a new capability setting lives.
- The README has the index row, one waiting row (replacing the roles row), the manifest row pointing at
  Decision 6, and a routing row.

### Good to know

- `listProjectRoles()` takes no organisation, so the role list is project-wide, and it returns an empty
  list when it cannot read Zitadel. `GET /platform/roles` then falls back to `admin`, `agent`, `user`, so
  the fallback must never be used as truth for a check.
- The module page is derived from the installed workflows, not from a declaration, which is why a manifest
  is not needed yet and a typo in a seed still shows.
- The new read lists who holds which role across an organisation. It is admin-only and the build gets
  `/security-review`.

### Verification

- `prettier --check` and `pnpm check-adr-references`: pass. The facts were checked in
  `packages/auth/src/zitadel-management.ts`, `apps/api/src/routes/platform/roles.ts`,
  `apps/api/src/routes/workflows/canvas.ts`, `packages/workflow-engine/src/engine.ts` and
  `packages/db/src/module-catalog.ts`. Docs only, so no typecheck, lint or tests.
