import { describe, it, expect } from "vitest";
import {
  TRANSITION_OUTCOMES,
  isTransitionDeciding,
  isTransitionOutcome,
  classifyStateChangeByTransitions,
} from "./transition-outcome.js";
import { findServicePermittedInvalid } from "./service-permitted.js";

describe("transition-outcome rules (R1 / R4 / R5 / Q-1 / Q-7)", () => {
  it("recognizes exactly the five fixed outcomes", () => {
    expect(TRANSITION_OUTCOMES).toEqual([
      "approved",
      "returned",
      "rejected",
      "cancelled",
      "completed",
    ]);
    for (const o of TRANSITION_OUTCOMES) {
      expect(isTransitionOutcome(o)).toBe(true);
    }
    expect(isTransitionOutcome("escalated")).toBe(false);
  });

  it("defines deciding consistently for all outcomes and terminal states (Q-1)", () => {
    expect(isTransitionDeciding("approved", false)).toBe(true);
    expect(isTransitionDeciding("approved", true)).toBe(true);
    expect(isTransitionDeciding("rejected", false)).toBe(true);
    expect(isTransitionDeciding("rejected", true)).toBe(true);

    expect(isTransitionDeciding("returned", false)).toBe(false);
    expect(isTransitionDeciding("returned", true)).toBe(false);
    expect(isTransitionDeciding("completed", false)).toBe(false);
    expect(isTransitionDeciding("completed", true)).toBe(false);
    expect(isTransitionDeciding("cancelled", false)).toBe(false);
    expect(isTransitionDeciding("cancelled", true)).toBe(false);

    // Unlabelled transition: deciding iff target is terminal
    expect(isTransitionDeciding(null, true)).toBe(true);
    expect(isTransitionDeciding(null, false)).toBe(false);
  });

  it("classes bulk/override state changes using declared transitions between the same two states (R5)", () => {
    expect(classifyStateChangeByTransitions([], true)).toEqual({
      deciding: false,
      outcome: null,
    });
    expect(
      classifyStateChangeByTransitions([{ outcome: "completed" }], true),
    ).toEqual({ deciding: false, outcome: null });
    expect(
      classifyStateChangeByTransitions([{ outcome: "approved" }], false),
    ).toEqual({ deciding: true, outcome: "approved" });
    expect(
      classifyStateChangeByTransitions(
        [{ outcome: "approved" }, { outcome: "rejected" }],
        true,
      ),
    ).toEqual({ deciding: true, outcome: null });
    expect(classifyStateChangeByTransitions([{ outcome: null }], true)).toEqual(
      { deciding: true, outcome: null },
    );
  });

  it("forbids servicePermitted on both terminal transitions (even completed/cancelled) and deciding non-terminal transitions (Q-7)", () => {
    const terminal = new Set(["closed"]);
    const invalid = findServicePermittedInvalid(
      [
        {
          id: "1",
          fromState: "open",
          toState: "closed",
          label: "Close",
          servicePermitted: true,
          outcome: "completed",
        },
        {
          id: "2",
          fromState: "review",
          toState: "legal",
          label: "Approve stage",
          servicePermitted: true,
          outcome: "approved",
        },
        {
          id: "3",
          fromState: "open",
          toState: "in_progress",
          label: "Start",
          servicePermitted: true,
          outcome: "returned",
        },
      ],
      terminal,
    );
    expect(invalid.map((t) => t.id)).toEqual(["1", "2"]);
  });
});
