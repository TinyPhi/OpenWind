import { beforeEach, describe, expect, it, vi } from "vitest";

const row = vi.fn();
vi.mock("@platform/db", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  db: {
    select: () => ({
      from: () => ({ where: () => ({ limit: () => Promise.resolve(row()) }) }),
    }),
  },
}));

const { tenantAccessRefusal } = await import("./middleware.js");

let n = 0;
/** A new id each time: the status and allowlist are cached per tenant. */
const tenant = (): string => `tenant-${++n}`;

describe("tenantAccessRefusal (#1686)", () => {
  beforeEach(() => {
    row.mockReset();
  });

  it.each([
    [[{ status: "active", trialEndsAt: null, config: {} }], null],
    [[{ status: "suspended", trialEndsAt: null }], "TENANT_SUSPENDED"],
    [[{ status: "purged", trialEndsAt: null }], "TENANT_NOT_FOUND"],
    [[], "TENANT_NOT_FOUND"],
    [[{ status: "active", trialEndsAt: new Date(0) }], "TENANT_TRIAL_EXPIRED"],
    [
      [
        {
          status: "active",
          trialEndsAt: null,
          config: { ip_allowlist: ["10.0.0.0/8"] },
        },
      ],
      "IP_NOT_ALLOWED",
    ],
  ])("answers %j with %s", async (rows, expected) => {
    row.mockReturnValue(rows);
    expect(await tenantAccessRefusal(tenant(), "192.0.2.1")).toBe(expected);
  });
});
