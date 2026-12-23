## 2026-12-23 — reporting wording after the Superset scope call

**Session type:** Docs
**PR:** the one that carries this file
**Branch:** `docs/superset-wording-and-blockers`

The owner decided on 2026-12-09 that Superset is out of scope for current deployments and
prospects and stays optional; reporting for them is in-app dashboards. The decision is recorded in
ADR-019 and ADR-027 (PR #1447). Two other documents still described Superset as the reporting path.

### Done

- `CLAUDE.md`: the 3G track row now says in-app dashboards, Superset optional, and that Superset is out
  of scope for now. The compose line marks the `reporting` profile optional. The 3G status stays as it was.
- `docs/client-onboarding.md`: the Reporting row says Superset is optional and off unless chosen, and
  points at ADR-019. The two Superset bullets in the erasure log and in the audit section say they
  apply only where Superset is enabled.

### Good to know

- The in-app dashboards are not designed yet. Nothing here describes them beyond the scope call.
- The erasure and audit text for Superset is unchanged and still correct for any tenant that enables it.

### Verification

- `prettier --check` on both files: pass. Docs only, so no typecheck, lint or tests.
