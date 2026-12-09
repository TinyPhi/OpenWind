import { describe, it, expect, vi, beforeEach } from "vitest";

const mockForUpdate = vi.fn();
let mockCount: number | undefined = 0;
const selectCalls: string[] = [];

const dbMock = {
  select: vi.fn((cols: Record<string, unknown>) => {
    const isLock = "id" in cols;
    selectCalls.push(isLock ? "lock" : "count");
    const builder: Record<string, unknown> = {};
    builder["from"] = () => builder;
    builder["where"] = () => (isLock ? builder : Promise.resolve(rows()));
    builder["for"] = (mode: string) => {
      mockForUpdate(mode);
      return Promise.resolve([{ id: "t" }]);
    };
    return builder;
  }),
};

function rows(): Array<{ count: number }> {
  return mockCount === undefined ? [] : [{ count: mockCount }];
}

vi.mock("@platform/db", () => ({
  entityFields: {
    entityTypeId: "entity_type_id",
    tenantId: "tenant_id",
  },
  entityTypes: { id: "id" },
}));

vi.mock("drizzle-orm", () => ({
  and: vi.fn(),
  eq: vi.fn(),
  or: vi.fn(),
  isNull: vi.fn(),
  sql: vi.fn(() => "count"),
}));

const { assertFieldCapacity, MAX_FIELDS_PER_ENTITY_TYPE } =
  await import("./field-limits.js");

describe("assertFieldCapacity (#1250)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    selectCalls.length = 0;
    mockCount = 0;
  });

  it("allows 200 fields and no more", () => {
    expect(MAX_FIELDS_PER_ENTITY_TYPE).toBe(200);
  });

  it("allows an add while the type has fewer than the maximum", async () => {
    mockCount = 199;
    await expect(
      assertFieldCapacity(dbMock as never, "t-1", "type-1"),
    ).resolves.toBeUndefined();
  });

  it("refuses an add at the maximum, naming the limit and the current count", async () => {
    mockCount = 200;
    await expect(
      assertFieldCapacity(dbMock as never, "t-1", "type-1"),
    ).rejects.toMatchObject({
      code: "FIELD_LIMIT_EXCEEDED",
      meta: { entityTypeId: "type-1", limit: 200, current: 200 },
    });
  });

  it("refuses a type that is already over the maximum", async () => {
    mockCount = 250;
    await expect(
      assertFieldCapacity(dbMock as never, "t-1", "type-1"),
    ).rejects.toMatchObject({ code: "FIELD_LIMIT_EXCEEDED" });
  });

  it("locks the entity type row before it counts, so concurrent adds queue", async () => {
    await assertFieldCapacity(dbMock as never, "t-1", "type-1");
    expect(selectCalls).toEqual(["lock", "count"]);
    expect(mockForUpdate).toHaveBeenCalledWith("update");
  });

  it("treats a missing count row as zero fields", async () => {
    mockCount = undefined;
    await expect(
      assertFieldCapacity(dbMock as never, "t-1", "type-1"),
    ).resolves.toBeUndefined();
  });
});
