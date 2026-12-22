import { describe, it, expect } from "vitest";
import engineSource from "../../../../packages/entity-engine/src/line-items-wiring.ts?raw";
import { LINE_ITEMS_BUILDER_ENABLED } from "./line-items-builder-flag.js";

// The builder is offered only once the engine accepts the field type, and both are flipped together
// (docs/specs/line-items-field.md T8). The engine's constant is read from its source: the admin UI
// must not import the entity engine.
describe("the line-items flags agree", () => {
  it("offers the builder exactly when the engine accepts the field type", () => {
    const match =
      /export const LINE_ITEMS_FIELD_ENABLED(?::\s*boolean)?\s*=\s*(true|false)\s*;/.exec(
        engineSource,
      );
    expect(match, "the engine's constant was not found").not.toBeNull();
    expect(LINE_ITEMS_BUILDER_ENABLED).toBe(match?.[1] === "true");
  });

  it("is off until the last slice of the line-items work", () => {
    expect(LINE_ITEMS_BUILDER_ENABLED).toBe(false);
  });
});
