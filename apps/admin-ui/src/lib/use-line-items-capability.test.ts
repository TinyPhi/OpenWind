import { describe, it, expect } from "vitest";
import { readLineItemsCapability } from "./use-line-items-capability.js";

describe("readLineItemsCapability", () => {
  it("reads the tenant's line-items capability from the settings response", () => {
    expect(
      readLineItemsCapability({ data: { capabilities: { lineItems: true } } }),
    ).toBe(true);
    expect(
      readLineItemsCapability({ data: { capabilities: { lineItems: false } } }),
    ).toBe(false);
  });

  it("reads anything unexpected as off, so a type the engine would refuse is never offered", () => {
    expect(readLineItemsCapability(undefined)).toBe(false);
    expect(readLineItemsCapability(null)).toBe(false);
    expect(readLineItemsCapability({ data: {} })).toBe(false);
    expect(readLineItemsCapability({ data: { capabilities: {} } })).toBe(false);
    expect(
      readLineItemsCapability({
        data: { capabilities: { lineItems: "true" } },
      }),
    ).toBe(false);
  });
});
