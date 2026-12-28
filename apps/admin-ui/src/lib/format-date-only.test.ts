import { afterEach, describe, expect, it, vi } from "vitest";
import { formatDateOnly } from "./format.js";

describe("formatDateOnly", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each(["America/New_York", "Asia/Kolkata", "UTC"])(
    "keeps the same day in %s",
    (tz) => {
      vi.stubEnv("TZ", tz);
      expect(formatDateOnly("2026-10-05")).toBe(
        new Date(2026, 9, 5).toLocaleDateString(),
      );
    },
  );

  it("leaves a date with a time, and anything else, to the caller", () => {
    expect(formatDateOnly("2026-10-05T10:00:00Z")).toBeNull();
    expect(formatDateOnly("soon")).toBeNull();
    expect(formatDateOnly(20261005)).toBeNull();
    expect(formatDateOnly(null)).toBeNull();
  });
});
