import { describe, it, expect } from "vitest";
import { hasReachableTerminal } from "./graph.js";

const open = { name: "open", isTerminal: false };
const review = { name: "review", isTerminal: false };
const done = { name: "done", isTerminal: true };

describe("hasReachableTerminal (#1249)", () => {
  it("is true when a chain of transitions reaches a terminal state", () => {
    expect(
      hasReachableTerminal(
        "open",
        [open, review, done],
        [
          { fromState: "open", toState: "review" },
          { fromState: "review", toState: "done" },
        ],
      ),
    ).toBe(true);
  });

  it("is false for a cycle that never reaches a terminal state", () => {
    expect(
      hasReachableTerminal(
        "open",
        [open, review, done],
        [
          { fromState: "open", toState: "review" },
          { fromState: "review", toState: "open" },
        ],
      ),
    ).toBe(false);
  });

  it("is false when a terminal state exists but nothing leads to it", () => {
    expect(
      hasReachableTerminal(
        "open",
        [open, review, done],
        [{ fromState: "review", toState: "done" }],
      ),
    ).toBe(false);
  });

  it("is false for a workflow with no transitions at all", () => {
    expect(hasReachableTerminal("open", [open, done], [])).toBe(false);
  });

  it("is true when any one branch reaches a terminal state, whatever the others do", () => {
    expect(
      hasReachableTerminal(
        "open",
        [open, review, done],
        [
          { fromState: "open", toState: "review" },
          { fromState: "review", toState: "open" },
          { fromState: "open", toState: "done" },
        ],
      ),
    ).toBe(true);
  });

  it("follows transitions only in their own direction", () => {
    expect(
      hasReachableTerminal(
        "open",
        [open, done],
        [{ fromState: "done", toState: "open" }],
      ),
    ).toBe(false);
  });

  it("ignores a transition to a name that is not a state, and survives a self-loop", () => {
    expect(
      hasReachableTerminal(
        "open",
        [open, done],
        [
          { fromState: "open", toState: "open" },
          { fromState: "open", toState: "ghost" },
        ],
      ),
    ).toBe(false);
  });

  it("is true when the starting state is itself terminal", () => {
    expect(hasReachableTerminal("done", [done], [])).toBe(true);
  });
});
