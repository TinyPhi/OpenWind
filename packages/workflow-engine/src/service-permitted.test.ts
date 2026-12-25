import { describe, it, expect } from "vitest";
import {
  findServicePermittedTerminal,
  throwServicePermittedTerminal,
  type ServicePermittedCandidate,
} from "./service-permitted.js";
import { WorkflowError } from "./errors.js";

function candidate(
  over: Partial<ServicePermittedCandidate>,
): ServicePermittedCandidate {
  return {
    id: "t-1",
    fromState: "open",
    toState: "in_progress",
    label: "Start",
    servicePermitted: true,
    ...over,
  };
}

const TERMINAL = new Set(["closed", "rejected"]);

describe("findServicePermittedTerminal (integration contract D9, V6)", () => {
  it("returns a service-permitted transition into a terminal state", () => {
    const into = candidate({ id: "t-2", toState: "closed" });
    expect(findServicePermittedTerminal([into], TERMINAL)).toEqual([into]);
  });

  it("returns nothing for a service-permitted transition into a non-terminal state", () => {
    expect(findServicePermittedTerminal([candidate({})], TERMINAL)).toEqual([]);
  });

  it("returns nothing for an unflagged transition into a terminal state", () => {
    expect(
      findServicePermittedTerminal(
        [candidate({ toState: "closed", servicePermitted: false })],
        TERMINAL,
      ),
    ).toEqual([]);
  });

  it("returns every offending transition, not only the first", () => {
    const a = candidate({ id: "a", toState: "closed" });
    const b = candidate({ id: "b", toState: "rejected" });
    expect(
      findServicePermittedTerminal([a, candidate({}), b], TERMINAL),
    ).toEqual([a, b]);
  });
});

describe("throwServicePermittedTerminal", () => {
  it("throws SERVICE_PERMITTED_TERMINAL naming each offending transition", () => {
    const into = candidate({ id: "t-9", toState: "closed", label: "Close" });
    let caught: unknown;
    try {
      throwServicePermittedTerminal([into]);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(WorkflowError);
    expect(caught).toMatchObject({
      code: "SERVICE_PERMITTED_TERMINAL",
      meta: {
        transitions: [
          { id: "t-9", fromState: "open", toState: "closed", label: "Close" },
        ],
      },
    });
  });
});
