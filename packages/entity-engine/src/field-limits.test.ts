import { describe, it, expect, vi, beforeEach } from "vitest";

let mockCount: number | undefined = 0;
const calls: string[] = [];
const lockKeys: unknown[] = [];

const dbMock = {
  execute: vi.fn((statement: { values: unknown[] }) => {
    calls.push("lock");
    lockKeys.push(statement.values[0]);
    return Promise.resolve([]);
  }),
  select: vi.fn(() => {
    calls.push("count");
    const builder: Record<string, unknown> = {};
    builder["from"] = () => builder;
    builder["where"] = () => Promise.resolve(rows());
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
}));

vi.mock("drizzle-orm", () => ({
  and: vi.fn(),
  eq: vi.fn(),
  or: vi.fn(),
  isNull: vi.fn(),
  sql: vi.fn((_strings: TemplateStringsArray, ...values: unknown[]) => ({
    values,
  })),
}));

const { assertFieldCapacity, MAX_FIELDS_PER_ENTITY_TYPE } =
  await import("./field-limits.js");

describe("assertFieldCapacity (#1250)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    calls.length = 0;
    lockKeys.length = 0;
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

  it("takes the lock before it counts, so concurrent adds queue", async () => {
    await assertFieldCapacity(dbMock as never, "t-1", "type-1");
    expect(calls).toEqual(["lock", "count"]);
  });

  it("locks per tenant and type: another tenant or another type has a different lock", async () => {
    await assertFieldCapacity(dbMock as never, "t-1", "type-1");
    await assertFieldCapacity(dbMock as never, "t-1", "type-1");
    await assertFieldCapacity(dbMock as never, "t-2", "type-1");
    await assertFieldCapacity(dbMock as never, "t-1", "type-2");
    expect(lockKeys[0]).toBe(lockKeys[1]);
    expect(new Set(lockKeys).size).toBe(3);
  });

  it("treats a missing count row as zero fields", async () => {
    mockCount = undefined;
    await expect(
      assertFieldCapacity(dbMock as never, "t-1", "type-1"),
    ).resolves.toBeUndefined();
  });
});
