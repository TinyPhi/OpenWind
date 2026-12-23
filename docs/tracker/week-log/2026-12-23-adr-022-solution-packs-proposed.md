## 2026-12-23 — ADR-022 Amendment 2 proposed: solution packs for real tenants

**Session type:** Docs
**PR:** the one that carries this file
**Branch:** `docs/adr-022-solution-packs`

At the owner's instruction, a Proposed Amendment 2 to ADR-022 was drafted from decision D11 of the
inspection module spec (PR #1442). Acceptance stays with the owner.

### Done

- Amendment 2: a pack gets a mode (`demo` by default, or `solution`); a solution pack is configuration
  only, applies only to a named non-sandbox tenant, never wipes, and is additive and idempotent;
  `tenant_pack_versions` makes a re-apply a no-op; platform staff apply it with an audit entry; the
  lint and the `app_user` guard stay, and only the sandbox check changes.
- The README lists it as waiting on the owner.

### Good to know

- This widens the trust model from sandboxes to real tenants, so Decisions 4 and 5 need explicit acceptance.
- Automations in a solution pack are live. A pack that should not act yet has to ship its rules switched off.
- Open questions Q-1 (one loader or two) and Q-2 (is the lint plus review enough for production) have an
  owner and a trigger.

### Verification

- `prettier --check` and `pnpm check-adr-references`: pass. The guard, the sandbox refusal and the
  reset-first message were checked in `apps/worker/src/demo-pack/`. Docs only, so no typecheck, lint or tests.
