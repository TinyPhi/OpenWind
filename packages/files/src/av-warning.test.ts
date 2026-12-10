import { describe, it, expect, vi, beforeEach } from "vitest";

const warn = vi.fn();
vi.mock("@platform/logger", () => ({
  logger: { warn: (...args: unknown[]) => warn(...args), info: vi.fn() },
}));
vi.mock("@platform/config", () => ({ env: { SKIP_AV_SCAN: false } }));

const { logAvScanSkipWarning } = await import("./av-warning.js");

beforeEach(() => warn.mockClear());

describe("logAvScanSkipWarning (#1340)", () => {
  it("warns once, naming the setting and the fix, when scanning is skipped", () => {
    logAvScanSkipWarning(true);
    expect(warn).toHaveBeenCalledTimes(1);
    const message = String(warn.mock.calls[0]?.[1]);
    expect(message).toContain("SKIP_AV_SCAN=true");
    expect(message).toContain("WITHOUT being scanned");
    expect(message).toContain("--profile av");
  });

  it("is silent when scanning is on", () => {
    logAvScanSkipWarning(false);
    expect(warn).not.toHaveBeenCalled();
  });

  it("reads the setting from the config when it is not passed", async () => {
    const { env } = await import("@platform/config");
    env.SKIP_AV_SCAN = true;
    try {
      logAvScanSkipWarning();
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      env.SKIP_AV_SCAN = false;
    }
    logAvScanSkipWarning();
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
