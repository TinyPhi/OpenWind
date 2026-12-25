# 2026-12-25 — Next steps spec (#1582)

**Track:** none (workflow engine and admin UI; found in the #691 walk-through).
**Decision:** owner, 2026-12-25: write the engine answer once and show it everywhere, with three defaults (visibility, an additive endpoint, a human-written ADR).

## Done

- `docs/specs/next-steps.md` added as a draft: an engine answer (`ready`, `needs_input`, `blocked`, with typed reason codes and who the record is waiting on), a type-aware rule for "required field is filled", one shared component, and a typed history vocabulary.
- ADR-033 is claimed on #1582 for the owner to write (amends ADR-006).
- `/spec-review` run once. Applied: the answer is always for the caller (no on-behalf-of parameter), a stale-answer requirement, measurable cost checks, #1580 allowed to ship on its own track.

## Found while reading the code

- `getAvailableTransitions` drops a transition the person cannot take and returns no reason; a failed segregation rule is refused as `CONDITION_NOT_MET` with no detail.
- `executeTransition` checks a required field by presence of any value, and the transition dialog collects required fields as text, so a file field has no picker there. `FieldInput` already has one (`file-field-picker.tsx`).
- The #691 stack was missing a migration because the migrate image had not been rebuilt, so the page showed no actions and no error.

## Not done

- No code. The spec waits for review, then ADR-033 (the owner), then phase 1.
