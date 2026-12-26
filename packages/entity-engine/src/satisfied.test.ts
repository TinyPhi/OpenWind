import { describe, expect, it } from "vitest";
import {
  collectFileIds,
  fillStatus,
  satisfied,
  type SatisfiedContext,
} from "./satisfied.js";

const RECORD = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

function ctx(
  files: Array<[string, { entityId: string | null; scanStatus: string }]>,
  skipAvScan = false,
): SatisfiedContext {
  return { entityId: RECORD, skipAvScan, files: new Map(files) };
}

describe("satisfied", () => {
  it("keeps today's rule for other field types: null, undefined and empty string are missing", () => {
    const c = ctx([]);
    expect(satisfied("text", null, c)).toBe(false);
    expect(satisfied("text", undefined, c)).toBe(false);
    expect(satisfied("text", "", c)).toBe(false);
    expect(satisfied("text", "x", c)).toBe(true);
    expect(satisfied("number", 0, c)).toBe(true);
    expect(satisfied("boolean", false, c)).toBe(true);
  });

  it("fills a file field only with a clean file of this record", () => {
    const c = ctx([["f1", { entityId: RECORD, scanStatus: "clean" }]]);
    expect(satisfied("file", "f1", c)).toBe(true);
  });

  it.each(["quarantined", "scan_failed", "deleted"])(
    "does not fill a file field with a %s file",
    (scanStatus) => {
      const c = ctx([["f1", { entityId: RECORD, scanStatus }]]);
      expect(fillStatus("file", "f1", c)).toBe("missing");
    },
  );

  it("shows a pending file as waiting for the scan, not as missing", () => {
    const c = ctx([["f1", { entityId: RECORD, scanStatus: "pending" }]]);
    expect(fillStatus("file", "f1", c)).toBe("pending_scan");
    expect(satisfied("file", "f1", c)).toBe(false);
  });

  it("counts an unscanned file only where scanning is off", () => {
    const files: Array<[string, { entityId: string; scanStatus: string }]> = [
      ["f1", { entityId: RECORD, scanStatus: "unscanned" }],
    ];
    expect(satisfied("file", "f1", ctx(files, false))).toBe(false);
    expect(satisfied("file", "f1", ctx(files, true))).toBe(true);
  });

  it("never fills with another record's file, an unknown file, or a file with no record", () => {
    const c = ctx([
      ["other", { entityId: OTHER, scanStatus: "clean" }],
      ["loose", { entityId: null, scanStatus: "clean" }],
    ]);
    expect(satisfied("file", "other", c)).toBe(false);
    expect(satisfied("file", "loose", c)).toBe(false);
    expect(satisfied("file", "nobody-knows-it", c)).toBe(false);
  });

  it("fills a files field when at least one file is usable, and waits when only pending ones exist", () => {
    const c = ctx([
      ["a", { entityId: RECORD, scanStatus: "quarantined" }],
      ["b", { entityId: RECORD, scanStatus: "clean" }],
      ["p", { entityId: RECORD, scanStatus: "pending" }],
    ]);
    expect(fillStatus("files", ["a", "b"], c)).toBe("filled");
    expect(fillStatus("files", ["a", "p"], c)).toBe("pending_scan");
    expect(fillStatus("files", ["a"], c)).toBe("missing");
    expect(fillStatus("files", [], c)).toBe("missing");
    expect(fillStatus("files", "b", c)).toBe("missing");
  });

  it("needs at least one row for a line-items field", () => {
    const c = ctx([]);
    expect(satisfied("line_items", [{ id: "r1" }], c)).toBe(true);
    expect(satisfied("line_items", [], c)).toBe(false);
    expect(satisfied("line_items", null, c)).toBe(false);
  });
});

describe("collectFileIds", () => {
  it("collects ids from file and files fields only", () => {
    const types = new Map([
      ["doc", "file"],
      ["pack", "files"],
      ["note", "text"],
    ]);
    expect(
      collectFileIds(types, {
        doc: "f1",
        pack: ["f2", "", "f3"],
        note: "f4",
      }),
    ).toEqual(["f1", "f2", "f3"]);
  });
});
