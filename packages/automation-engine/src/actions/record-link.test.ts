import { describe, it, expect, vi } from "vitest";

vi.mock("@platform/db", () => ({
  entityInstances: { id: "id", tenantId: "tenant_id", entityTypeId: "type_id" },
  entityTypes: { id: "id", tenantId: "tenant_id", name: "name" },
}));

const { buildRecordLink } = await import("./record-link.js");

function dbReturning(rows: Array<{ typeName: string }>) {
  return {
    select: () => ({
      from: () => ({
        innerJoin: () => ({
          where: () => ({ limit: () => Promise.resolve(rows) }),
        }),
      }),
    }),
  } as never;
}

describe("buildRecordLink", () => {
  it("builds the address the admin UI serves, with the type name as a slug", async () => {
    const db = dbReturning([{ typeName: "Support Ticket (IT)" }]);
    expect(await buildRecordLink(db, "t-1", "i-1")).toBe(
      "/records/support-ticket-it/i-1",
    );
  });

  it("returns null when the record is not visible", async () => {
    expect(await buildRecordLink(dbReturning([]), "t-1", "i-1")).toBeNull();
  });
});
