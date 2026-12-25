## 2026-12-24 — evidence-on-close R3: data-subject requests about evidence others uploaded (#1531)

**Session type:** Docs
**PR:** the one that carries this file
**Branch:** `docs/PLAT-1531-r3-data-subject-requests`

Follow-up from suggestion S-3 on PR #1522.

### Done

- R3 of `docs/specs/evidence-on-close.md` now says how support handles a data subject's request about their personal
  data inside evidence that someone else uploaded, gave or accepted: a tenant admin flags the item as holding that
  person's data, and erasing the person then removes it. The erasure rule itself is unchanged.
