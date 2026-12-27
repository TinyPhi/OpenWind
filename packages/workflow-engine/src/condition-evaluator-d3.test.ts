import { describe, expect, it } from "vitest";
import { evaluateConditionTree } from "./condition-evaluator.js";

describe("actor_is_creator and actor_not_creator with D3 service slug precedence", () => {
  it("resolves creator by slug for a service actor on a source-linked item", () => {
    const actor = {
      actorId: "service:successor",
      createdBy: "service:original",
      assignedTo: null,
      sourceSystem: "assetflow",
      actorSourceSlug: "assetflow",
    };

    expect(evaluateConditionTree({ op: "actor_is_creator" }, {}, actor)).toBe(
      true,
    );
    expect(evaluateConditionTree({ op: "actor_not_creator" }, {}, actor)).toBe(
      false,
    );
  });

  it("does not treat a service without the matching slug as creator even if createdBy matches", () => {
    const actor = {
      actorId: "service:original",
      createdBy: "service:original",
      assignedTo: null,
      sourceSystem: "assetflow",
      actorSourceSlug: null,
    };

    expect(evaluateConditionTree({ op: "actor_is_creator" }, {}, actor)).toBe(
      false,
    );
    expect(evaluateConditionTree({ op: "actor_not_creator" }, {}, actor)).toBe(
      true,
    );
  });

  it("preserves createdBy comparison for pre-T3 items and human actors", () => {
    const legacyService = {
      actorId: "service:original",
      createdBy: "service:original",
      assignedTo: null,
      sourceSystem: null,
    };
    expect(
      evaluateConditionTree({ op: "actor_is_creator" }, {}, legacyService),
    ).toBe(true);

    const human = {
      actorId: "user-1",
      createdBy: "user-2",
      assignedTo: null,
      sourceSystem: "assetflow",
      actorSourceSlug: "assetflow",
    };
    expect(evaluateConditionTree({ op: "actor_is_creator" }, {}, human)).toBe(
      false,
    );
    expect(evaluateConditionTree({ op: "actor_not_creator" }, {}, human)).toBe(
      true,
    );
  });
});
