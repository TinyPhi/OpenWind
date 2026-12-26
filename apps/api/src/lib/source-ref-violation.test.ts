import { describe, it, expect } from "vitest";
import { OPEN_SOURCE_REF_INDEX } from "@platform/db";
import {
  OPEN_SOURCE_REF_INDEX_NAME,
  isOpenSourceRefViolation,
} from "./source-ref-violation.js";

describe("isOpenSourceRefViolation", () => {
  it("names the same index as @platform/db", () => {
    expect(OPEN_SOURCE_REF_INDEX_NAME).toBe(OPEN_SOURCE_REF_INDEX);
  });

  it("recognises the index violation wrapped by Drizzle and raw", () => {
    const pg = Object.assign(new Error("duplicate key value"), {
      code: "23505",
      constraint_name: OPEN_SOURCE_REF_INDEX,
    });
    expect(
      isOpenSourceRefViolation(new Error("Failed query", { cause: pg })),
    ).toBe(true);
    expect(isOpenSourceRefViolation(pg)).toBe(true);
  });

  it("ignores another unique violation and errors with no code", () => {
    const other = Object.assign(new Error("duplicate key value"), {
      code: "23505",
      constraint_name: "some_other_uidx",
    });
    expect(isOpenSourceRefViolation(other)).toBe(false);
    expect(isOpenSourceRefViolation(new Error("boom"))).toBe(false);
    expect(isOpenSourceRefViolation("boom")).toBe(false);
  });
});
