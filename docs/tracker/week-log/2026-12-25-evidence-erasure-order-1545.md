# 2026-12-25 — Flag evidence before erasing the person (#1545)

**Track:** none (spec text; follow-up from the review of #1537).

## Done

- R3 of `docs/specs/evidence-on-close.md` now says the order: flag the item first, then erase the person, because
  after erasure nothing links the item to them.
- It also names the already-erased case: the content cannot be matched to the person, so a platform operator
  removes it by hand, item by item, with the same tombstone and the reason in the platform audit log.

## Not done

- No support runbook covers evidence erasure yet (the feature is not built), so the clause lives in the spec. The
  build task T4 should carry the manual removal path into a runbook.
