import { describe, expect, it } from "vitest";
import {
  CONFIG_DESCRIPTION_MAX_LENGTH,
  CONFIG_NAME_MAX_LENGTH,
  OnCallLabelSchema,
  ServiceFieldsSchema,
  TeamFieldsSchema,
} from "./config-fields.js";

describe("shared team, service and on-call label bounds (#1300)", () => {
  it("trims a name and refuses one that is empty after trimming", () => {
    expect(TeamFieldsSchema.parse({ name: "  North  " }).name).toBe("North");
    expect(TeamFieldsSchema.safeParse({ name: "   " }).success).toBe(false);
    expect(TeamFieldsSchema.safeParse({ name: "" }).success).toBe(false);
  });

  it("holds the documented length limits", () => {
    expect(CONFIG_NAME_MAX_LENGTH).toBe(200);
    expect(CONFIG_DESCRIPTION_MAX_LENGTH).toBe(2000);
    const name = "n".repeat(CONFIG_NAME_MAX_LENGTH);
    const description = "d".repeat(CONFIG_DESCRIPTION_MAX_LENGTH);
    expect(TeamFieldsSchema.safeParse({ name, description }).success).toBe(
      true,
    );
    expect(TeamFieldsSchema.safeParse({ name: name + "n" }).success).toBe(
      false,
    );
    expect(
      TeamFieldsSchema.safeParse({ name, description: description + "d" })
        .success,
    ).toBe(false);
  });

  it("a service also takes an optional team id that must be a uuid", () => {
    expect(ServiceFieldsSchema.safeParse({ name: "Cleaning" }).success).toBe(
      true,
    );
    expect(
      ServiceFieldsSchema.safeParse({ name: "Cleaning", teamId: "north" })
        .success,
    ).toBe(false);
  });

  it("an on-call label is bounded like a name", () => {
    expect(OnCallLabelSchema.parse(" Night ")).toBe("Night");
    expect(OnCallLabelSchema.safeParse("x".repeat(201)).success).toBe(false);
  });
});
