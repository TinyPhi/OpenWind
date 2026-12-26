# 2026-12-25 — next-steps spec follows ADR-033's "only steps their role can take" rule (#1582)

**Track:** 3H. **Decision:** owner, 2026-12-25 (G-3, choice C), recorded in ADR-033 Decision 3.

## Done

- The spec now says a caller sees only the steps their role can take. A step their role cannot take is never listed; it counts toward
  "waiting on someone else". `ROLE_MISSING` stays in refusals and the partner API only.
- R1, R3, R4, R6, R8 and R10, the answer shape and the O5 row follow that rule; V9 is new.
- `waitingOn.roles` and the assignee's name go only to a caller who can take at least one step of the state.

## Not done

- The spec stays `draft`; flipping it to `approved` is the owner's sign-off.
- No code. The build is T1 to T6, then the UI.
