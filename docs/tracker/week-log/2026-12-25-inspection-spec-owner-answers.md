# 2026-12-25 — inspection spec: owner answers to Q-1 and Q-4

**Track:** none (spec-driven, see "Spec-driven efforts outside the track table" in the tracker).
**Issue:** #1517 (Vijit's review points on the inspection spec). Docs only.

## Done

- Q-1 answered by the owner: the inspection review pack uses `evidence-on-close` on approve. OpenWind
  keeps the hash of each accepted file, who accepted it and when, never a copy of the product's
  checklist or photos. R4 gains a criterion for it, and section M no longer says OpenWind keeps nothing.
  The criterion waits until `evidence-on-close` is built.
- Q-4 answered by the owner: `findings` and `subject_title` are tagged `pii` by default, so the
  integration contract redacts them in every third-party read and outbound event. A pack that knows its
  text is clean may clear the tag.
- T12 now names contract T20 and #1473's verb gate as its dependencies (Vijit's G-2).
- R8 says the review screen explains an empty result as "no product sent it" (Vijit's S-2).

## Not done

- The line ADR and the reword of ADR-020 Amendment 1 stay with the owner (T11).
- `evidence-on-close` is still a draft spec; nothing is built.
