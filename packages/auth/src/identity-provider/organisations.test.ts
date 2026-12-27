import { beforeEach, describe, expect, it, vi } from "vitest";

const organisations = {
  createOrg: vi.fn(),
  deleteOrg: vi.fn(),
  grantProjectToOrg: vi.fn(),
  getOrgMetadataForUser: vi.fn(),
  setUserOrgMetadata: vi.fn(),
};
let capabilities = new Set<string>(["organisations.delete"]);
vi.mock("./index.js", () => ({
  getIdentityProvider: () => ({ id: "stub", capabilities, organisations }),
}));
vi.mock("@platform/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const exported = await import("./organisations.js");

describe("organisation operations go through the selected provider (ADR-032 S4)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    capabilities = new Set(["organisations.delete"]);
  });

  it.each([
    ["createOrg", ["name"]],
    ["deleteOrg", ["org"]],
    ["grantProjectToOrg", ["org"]],
    ["getOrgMetadataForUser", ["user", "tenant"]],
    ["setUserOrgMetadata", ["user", { title: "t" }]],
  ] as const)("%s passes its arguments on unchanged", async (name, args) => {
    organisations[name].mockResolvedValueOnce("answer");
    const call = exported[name] as (...a: unknown[]) => Promise<unknown>;
    expect(await call(...args)).toBe("answer");
    expect(organisations[name]).toHaveBeenLastCalledWith(...args);
  });

  it("answers not removed, without calling, when the provider cannot delete", async () => {
    capabilities = new Set();
    expect(await exported.deleteOrg("org")).toBe(false);
    expect(organisations.deleteOrg).not.toHaveBeenCalled();
  });
});
