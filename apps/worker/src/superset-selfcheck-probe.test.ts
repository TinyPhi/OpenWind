import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockOpen, mockErase, mockWarn } = vi.hoisted(() => ({
  mockOpen: vi.fn(),
  mockErase: vi.fn(),
  mockWarn: vi.fn(),
}));

vi.mock("@platform/logger", () => ({
  logger: { warn: mockWarn, info: vi.fn(), error: vi.fn() },
}));
vi.mock("./superset-erasure.js", () => ({
  openSession: mockOpen,
  eraseOnce: mockErase,
  supersetUrl: (path: string): string => `http://superset.test${path}`,
}));

import { confirmStage2Off } from "./superset-selfcheck-probe.js";

const SESSION = { accessToken: "t", csrfToken: "c", cookie: "k" };
const NOW = 1_700_000_000_000;

function status(over: Partial<Record<string, unknown>> = {}): void {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        stage2: false,
        erasure: true,
        owsubMarker: true,
        version: "6.1.0",
        ...over,
      }),
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockOpen.mockResolvedValue(SESSION);
  mockErase.mockResolvedValue({
    matchedUsers: 0,
    heldUsers: 0,
    deletedRows: 0,
    more: false,
  });
  status();
});

describe("confirmStage2Off (#1231)", () => {
  it("returns the check time when Superset says Stage 2 is off and the smoke erase is a no-op", async () => {
    expect(await confirmStage2Off(() => NOW)).toBe(NOW);
    expect(mockErase).toHaveBeenCalledTimes(1);
  });

  it("returns null when Superset says Stage 2 is on, without erasing anything", async () => {
    status({ stage2: true });
    expect(await confirmStage2Off(() => NOW)).toBeNull();
    expect(mockErase).not.toHaveBeenCalled();
  });

  it("returns null when Superset reports erasure unavailable", async () => {
    status({ erasure: false });
    expect(await confirmStage2Off(() => NOW)).toBeNull();
    expect(mockErase).not.toHaveBeenCalled();
  });

  it("returns null when the smoke erase is not a no-op", async () => {
    mockErase.mockResolvedValue({
      matchedUsers: 1,
      heldUsers: 0,
      deletedRows: 0,
      more: false,
    });
    expect(await confirmStage2Off(() => NOW)).toBeNull();
  });

  it("returns null, and logs a warning, when Superset cannot be reached", async () => {
    mockOpen.mockRejectedValue(new Error("connect ECONNREFUSED"));
    expect(await confirmStage2Off(() => NOW)).toBeNull();
    expect(mockWarn).toHaveBeenCalledTimes(1);
  });

  it("returns null when the status route fails or answers an unexpected shape", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, status: 500 }),
    );
    expect(await confirmStage2Off(() => NOW)).toBeNull();
    status({ stage2: "no" });
    expect(await confirmStage2Off(() => NOW)).toBeNull();
  });
});
