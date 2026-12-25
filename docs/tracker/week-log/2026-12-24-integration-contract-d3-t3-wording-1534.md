## 2026-12-24 — integration contract: D3 and T3 wording after PR #1520 (#1534)

**Session type:** Docs
**PR:** the one that carries this file
**Branch:** `docs/PLAT-1534-d3-t3-wording`

Non-blocking items from abmish's approval of PR #1520.

### Done

- D3: the disable-only sentence now reads "a recorded decision (2026-12-24, #1508)" in place of "not proposed by the author",
  which read like review history.
- D3, precedence rule item 2: the pre-T3 sentence cites #1508 as well as #1505.
- T3: notes that only slug transfer has a route so far (`POST /api-keys/services/:id/transfer-slug`, PR #1524) and
  that release has none yet, so the spec no longer implies an existing endpoint.

### Good to know

- Prettier re-pads the whole §T table when the T3 row grows, so the diff touches every row of it; only T3 changed.
