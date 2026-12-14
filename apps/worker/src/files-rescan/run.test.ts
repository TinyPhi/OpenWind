import { describe, it, expect, vi } from "vitest";

vi.mock("@platform/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const { FileError } = await import("@platform/files");
const { runFilesRescan } = await import("./run.js");

const TENANT = "aaaaaaaa-1353-4000-a000-000000000001";

function io(): {
  out: string[];
  err: string[];
  io: { out(l: string): void; err(l: string): void };
} {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { out: (l) => out.push(l), err: (l) => err.push(l) } };
}

describe("runFilesRescan exit codes (#1353)", () => {
  it("exits 0 and says how many were queued and how many are left", async () => {
    const c = io();
    const rescan = vi
      .fn()
      .mockResolvedValue({ queued: 3, failed: 0, remaining: 0 });
    expect(
      await runFilesRescan(["--tenant", TENANT, "--limit", "10"], c.io, rescan),
    ).toBe(0);
    expect(rescan).toHaveBeenCalledWith(TENANT, { limit: 10 });
    expect(c.out.join("\n")).toContain("3 file(s); 0 still unscanned");
    expect(c.err).toEqual([]);
  });

  it("tells the operator to run it again when files remain", async () => {
    const c = io();
    const rescan = vi
      .fn()
      .mockResolvedValue({ queued: 500, failed: 0, remaining: 40 });
    expect(await runFilesRescan(["--tenant", TENANT], c.io, rescan)).toBe(0);
    expect(rescan).toHaveBeenCalledWith(TENANT, {});
    expect(c.out.join("\n")).toContain("Run it again");
  });

  it("exits 1 when some files could not be queued", async () => {
    const c = io();
    const rescan = vi
      .fn()
      .mockResolvedValue({ queued: 2, failed: 1, remaining: 1 });
    expect(await runFilesRescan(["--tenant", TENANT], c.io, rescan)).toBe(1);
    expect(c.err.join("\n")).toContain("could not be queued");
  });

  it("exits 1 with its own message while scanning is skipped", async () => {
    const c = io();
    const rescan = vi.fn().mockRejectedValue(new FileError("SCAN_DISABLED"));
    expect(await runFilesRescan(["--tenant", TENANT], c.io, rescan)).toBe(1);
    expect(c.err.join("\n")).toContain("SKIP_AV_SCAN is true");
  });

  it("exits 1 with its own message for a tenant that is not active", async () => {
    const c = io();
    const rescan = vi.fn().mockRejectedValue(new FileError("TENANT_INACTIVE"));
    expect(await runFilesRescan(["--tenant", TENANT], c.io, rescan)).toBe(1);
    expect(c.err.join("\n")).toContain("deactivated, trial-expired or missing");
  });

  it("says where the results show up once files are queued", async () => {
    const c = io();
    const rescan = vi
      .fn()
      .mockResolvedValue({ queued: 1, failed: 0, remaining: 0 });
    await runFilesRescan(["--tenant", TENANT], c.io, rescan);
    expect(c.out.join("\n")).toContain("openwind_av_scan_total");
  });

  it("exits 1 on any other failure", async () => {
    const c = io();
    const rescan = vi.fn().mockRejectedValue(new Error("redis is down"));
    expect(await runFilesRescan(["--tenant", TENANT], c.io, rescan)).toBe(1);
    expect(c.err.join("\n")).toContain("redis is down");
  });

  it("exits 2, and queues nothing, for a missing or malformed tenant or limit", async () => {
    for (const argv of [
      [],
      ["--tenant"],
      ["--tenant", "not-a-uuid"],
      ["--tenant", TENANT, "--limit", "0"],
      ["--tenant", TENANT, "--limit", "ten"],
      ["--tenant", TENANT, "--limit", "1.5"],
    ]) {
      const c = io();
      const rescan = vi.fn();
      expect(await runFilesRescan(argv, c.io, rescan)).toBe(2);
      expect(rescan).not.toHaveBeenCalled();
    }
  });
});
