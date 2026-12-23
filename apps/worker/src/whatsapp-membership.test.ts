/**
 * Who may still get WhatsApp alerts: active users of the tenant's Zitadel
 * org with at least one role (owner decision 2026-12-10). Zitadel is mocked.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const { zitadel } = vi.hoisted(() => ({
  zitadel: {
    orgId: "org-1" as string | null,
    // listOrgUsers returns active human users only.
    users: [] as Array<{ userId: string }>,
    roles: new Map<string, string[]>(),
    complete: true,
  },
}));

vi.mock("@platform/auth", () => ({
  lookupOrgIdByTenantId: () => Promise.resolve(zitadel.orgId),
  listOrgUsers: () => Promise.resolve(zitadel.users),
  readUserRoles: () =>
    Promise.resolve({
      rolesByUserId: zitadel.roles,
      complete: zitadel.complete,
    }),
}));

const { getWhatsAppMemberIds } = await import("./whatsapp-membership.js");

const TENANT = "11111111-1111-4111-8111-111111111111";

beforeEach(() => {
  zitadel.orgId = "org-1";
  zitadel.complete = true;
  zitadel.users = [{ userId: "u-admin" }, { userId: "u-bob" }];
  zitadel.roles = new Map([
    ["u-admin", ["admin"]],
    ["u-bob", ["agent"]],
  ]);
});

describe("getWhatsAppMemberIds", () => {
  it("lists active org users who hold a role", async () => {
    expect(await getWhatsAppMemberIds(TENANT)).toEqual(
      new Set(["u-admin", "u-bob"]),
    );
  });

  it("leaves out a user removed from the org (deleted, deactivated or locked)", async () => {
    zitadel.users = [{ userId: "u-admin" }];
    expect(await getWhatsAppMemberIds(TENANT)).toEqual(new Set(["u-admin"]));
  });

  it("leaves out a user whose roles were all taken away", async () => {
    zitadel.roles = new Map([
      ["u-admin", ["admin"]],
      ["u-bob", []],
    ]);
    expect(await getWhatsAppMemberIds(TENANT)).toEqual(new Set(["u-admin"]));
  });

  it.each([
    ["no org is mapped to the tenant", () => (zitadel.orgId = null)],
    ["Zitadel returned no users", () => (zitadel.users = [])],
    ["Zitadel returned no role grants", () => (zitadel.roles = new Map())],
    ["the list of role grants is incomplete", () => (zitadel.complete = false)],
  ])("is unknown (null) when %s", async (_label, arrange) => {
    arrange();
    expect(await getWhatsAppMemberIds(TENANT)).toBeNull();
  });
});
