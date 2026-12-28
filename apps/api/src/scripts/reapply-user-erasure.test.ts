import { describe, it, expect, vi } from "vitest";

const mockReapply = vi.fn();
vi.mock("../services/reapply-erasure.js", () => ({
  reapplyPastErasures: (...args: unknown[]) => mockReapply(...args),
}));
vi.mock("@platform/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

describe("reapply-user-erasure script (#1724)", () => {
  it("exits with status 1 when an erasure failed", async () => {
    mockReapply.mockResolvedValue([
      { tenantId: "t", reapplied: [], skippedMembers: [], failed: ["u"] },
    ]);
    const exit = vi
      .spyOn(process, "exit")
      .mockImplementation(() => undefined as never);
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const argv = process.argv;
    process.argv = ["node", "reapply-user-erasure.js"];

    await import("./reapply-user-erasure.js");
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1));

    expect(mockReapply).toHaveBeenCalledWith({ apply: false });
    process.argv = argv;
    process.exitCode = 0;
  });
});
