import { describe, it, expect, vi } from "vitest";

vi.mock("@platform/config", () => ({ env: { SKIP_AV_SCAN: false } }));

const { isServableScanStatus } = await import("./scan-status.js");

describe("isServableScanStatus (#1340)", () => {
  it("serves a clean file whatever the setting", () => {
    expect(isServableScanStatus("clean", false)).toBe(true);
    expect(isServableScanStatus("clean", true)).toBe(true);
  });

  it("serves an unscanned file only while scanning is skipped", () => {
    expect(isServableScanStatus("unscanned", true)).toBe(true);
    expect(isServableScanStatus("unscanned", false)).toBe(false);
  });

  it("refuses every other status, and one it does not know", () => {
    for (const status of [
      "pending",
      "quarantined",
      "scan_failed",
      "deleted",
      "",
      "CLEAN",
      "something_new",
    ]) {
      expect(isServableScanStatus(status, true)).toBe(false);
      expect(isServableScanStatus(status, false)).toBe(false);
    }
  });

  it("reads the setting from the config when it is not passed", () => {
    expect(isServableScanStatus("unscanned")).toBe(false);
  });
});
