import { describe, it, expect } from "vitest";
import {
  EXPRESSION_CASES,
  TABLE_CASES,
  VALIDATION_CASES,
  runConformance,
} from "./index.js";

describe("shared conformance set", () => {
  it("has at least 60 cases", () => {
    expect(EXPRESSION_CASES.length).toBeGreaterThanOrEqual(60);
    expect(
      EXPRESSION_CASES.length + TABLE_CASES.length + VALIDATION_CASES.length,
    ).toBeGreaterThanOrEqual(60);
  });

  it("has unique case names, so a failure names exactly one case", () => {
    const names = [
      ...EXPRESSION_CASES,
      ...TABLE_CASES,
      ...VALIDATION_CASES,
    ].map((c) => c.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it("passes every case", () => {
    const report = runConformance();
    expect(report.failures).toEqual([]);
    expect(report.total).toBeGreaterThanOrEqual(60);
  });
});
