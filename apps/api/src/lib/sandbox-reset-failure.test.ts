import { describe, it, expect } from "vitest";
import { describeResetFailure } from "./sandbox-reset-failure.js";

describe("describeResetFailure (#1261)", () => {
  it.each([
    ["SANDBOX_RESET_PACK_SWITCH_UNSUPPORTED", 409, "PACK_SWITCH_UNSUPPORTED"],
    ["SANDBOX_RESET_PACK_SANDBOX_NOT_EMPTY", 409, "PACK_SANDBOX_NOT_EMPTY"],
    ["SANDBOX_RESET_PACK_MODULES_CONFLICT", 409, "PACK_MODULES_CONFLICT"],
    ["SANDBOX_RESET_PACK_INVALID", 422, "PACK_INVALID"],
    ["SANDBOX_RESET_PACK_UNREADABLE", 500, "PACK_UNREADABLE"],
    ["SANDBOX_RESET_PACK_APPLY_FAILED", 500, "PACK_APPLY_FAILED"],
    ["SANDBOX_RESET_PACK_ROLE_GRANT_FAILED", 500, "PACK_ROLE_GRANT_FAILED"],
  ])("maps %s to %i %s", (code, status, error) => {
    const out = describeResetFailure(`${code}: some reason`);
    expect(out).toEqual({ status, error, message: "some reason" });
  });

  it("uses a default message when the worker gave only the code", () => {
    const out = describeResetFailure("SANDBOX_RESET_PACK_UNREADABLE");
    expect(out?.status).toBe(500);
    expect(out?.message).toMatch(/could not be read/);
  });

  it("keeps the worker's reason, which is written for the admin", () => {
    const out = describeResetFailure(
      'SANDBOX_RESET_PACK_SWITCH_UNSUPPORTED: this sandbox was built from "a" and cannot be switched to "b"',
    );
    expect(out?.message).toBe(
      'this sandbox was built from "a" and cannot be switched to "b"',
    );
  });

  it("caps a long reason", () => {
    const out = describeResetFailure(
      `SANDBOX_RESET_PACK_INVALID: ${"x".repeat(1000)}`,
    );
    expect(out?.message).toHaveLength(400);
  });

  it.each([
    "SANDBOX_RESET_LOCK_NOT_ACQUIRED",
    "SANDBOX_RESET_TENANT_NOT_FOUND",
    "connection reset by peer",
    "Reset timed out",
    "",
  ])("leaves %j to the generic answer", (reason) => {
    expect(describeResetFailure(reason)).toBeNull();
  });
});
