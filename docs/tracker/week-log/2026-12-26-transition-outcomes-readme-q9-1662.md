## 2026-12-26 — Specs index: mark transition-outcomes Q-9 answered (#1662)

**Session type:** Docs
**PR:** the one that carries this file
**Branch:** `docs/PLAT-1662-transition-outcomes-q9`

### Done

- **`docs/specs/README.md`:** updated the `transition-outcomes` row so it no longer shows Q-9 as open. It now notes that Q-9 was answered on 2026-12-26 (PR #1659): a service key with no recorded creator notifies the tenant's current admins.
- **`docs/specs/inspection-module.md`:** updated the `transition-outcomes` reference in `engine gate` from `(draft)` to `(approved)`.
- Verified PR #1649 is already merged (`e4c8774d`) without updating that row, and no other open PR touches `docs/specs/README.md`.

### Not done

- No-admin tenant test for the cleared-flag notice stays with the future T4 build for `transition-outcomes`.
