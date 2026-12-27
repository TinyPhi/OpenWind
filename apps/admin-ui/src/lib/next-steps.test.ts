import { describe, it, expect } from "vitest";
import { needsRecordPage } from "./next-steps.js";

const defs = [
  { name: "reason", fieldType: "long_text" },
  { name: "evidence", fieldType: "file" },
  { name: "photos", fieldType: "files" },
  { name: "lines", fieldType: "line_items" },
  { name: "amount", fieldType: "currency" },
];

describe("needsRecordPage", () => {
  it("is true for a step that needs a file, several files or a line-items table", () => {
    expect(needsRecordPage(["evidence"], defs)).toBe(true);
    expect(needsRecordPage(["photos"], defs)).toBe(true);
    expect(needsRecordPage(["lines"], defs)).toBe(true);
  });

  it("is true when one of several required fields is a file", () => {
    expect(needsRecordPage(["reason", "amount", "evidence"], defs)).toBe(true);
  });

  it("is false for a step whose fields the move dialog can fill", () => {
    expect(needsRecordPage(["reason", "amount"], defs)).toBe(false);
  });

  it("is false when the step requires nothing, or a field the type does not define", () => {
    expect(needsRecordPage([], defs)).toBe(false);
    expect(needsRecordPage(["unknown_field"], defs)).toBe(false);
  });
});
