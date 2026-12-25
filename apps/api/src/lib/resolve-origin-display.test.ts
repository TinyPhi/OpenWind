import { describe, it, expect, vi, beforeEach } from "vitest";

const getUserByIdMock = vi.fn();
vi.mock("./zitadel-management.js", () => ({
  getUserById: (...args: unknown[]) => getUserByIdMock(...args),
}));

const {
  batchLookupApplicationNames,
  batchLookupPerformerNames,
  resolveOriginDisplay,
  toOriginDisplay,
} = await import("./resolve-origin-display.js");

const SERVICE_ACTOR = "service:88888888-8888-4888-8888-888888881558";

beforeEach(() => {
  getUserByIdMock.mockReset();
});

// #1558: a service key's row stores its own identity as the origin client and
// the performer. A service is not a Zitadel user.
describe("origin display for a service identity (#1558)", () => {
  it("never asks Zitadel about a service performer", async () => {
    getUserByIdMock.mockResolvedValue({
      userId: "person-1",
      displayName: "Person One",
      loginName: "person1",
    });
    const names = await batchLookupPerformerNames([
      {
        originMechanism: "api",
        originOidcClientId: SERVICE_ACTOR,
        originPerformerUserId: SERVICE_ACTOR,
      },
      {
        originMechanism: "api",
        originOidcClientId: "client-1",
        originPerformerUserId: "person-1",
      },
    ]);
    expect(getUserByIdMock).toHaveBeenCalledTimes(1);
    expect(getUserByIdMock).toHaveBeenCalledWith("person-1");
    expect(names.has(SERVICE_ACTOR)).toBe(false);
    expect(names.get("person-1")).toBe("Person One");
  });

  it("names a service performer from the client map", () => {
    expect(
      toOriginDisplay(
        {
          originMechanism: "api",
          originOidcClientId: SERVICE_ACTOR,
          originPerformerUserId: SERVICE_ACTOR,
        },
        new Map([[SERVICE_ACTOR, "Asset Service"]]),
      ),
    ).toEqual({
      mechanism: "api",
      appName: "Asset Service",
      performerUserId: SERVICE_ACTOR,
      performerDisplayName: "Asset Service",
    });
  });

  it("falls back to the placeholder and the raw id for an unknown service", () => {
    expect(
      toOriginDisplay(
        {
          originMechanism: "api",
          originOidcClientId: SERVICE_ACTOR,
          originPerformerUserId: SERVICE_ACTOR,
        },
        new Map(),
      ),
    ).toEqual({
      mechanism: "api",
      appName: "Unknown application",
      performerUserId: SERVICE_ACTOR,
      performerDisplayName: SERVICE_ACTOR,
    });
  });

  it("does not use the client map for a person performer", () => {
    expect(
      toOriginDisplay(
        {
          originMechanism: "api",
          originOidcClientId: "client-1",
          originPerformerUserId: "person-1",
        },
        new Map([
          ["client-1", "Partner App"],
          ["person-1", "should not be used"],
        ]),
      ),
    ).toEqual({
      mechanism: "api",
      appName: "Partner App",
      performerUserId: "person-1",
      performerDisplayName: "person-1",
    });
  });

  // The id is parsed with z.guid() before any lookup, so a malformed one never
  // reaches the database (with no database here, a query would fail the test)
  // or Zitadel.
  it("shows a malformed service id as an unknown application without any lookup", async () => {
    const MALFORMED = "service:not-a-uuid";
    const row = {
      originMechanism: "api",
      originOidcClientId: MALFORMED,
      originPerformerUserId: MALFORMED,
    };
    expect(await resolveOriginDisplay("tenant-1", row)).toEqual({
      mechanism: "api",
      appName: "Unknown application",
      performerUserId: MALFORMED,
      performerDisplayName: MALFORMED,
    });
    expect(await batchLookupApplicationNames("tenant-1", [row])).toEqual(
      new Map(),
    );
    expect(getUserByIdMock).not.toHaveBeenCalled();
  });
});
