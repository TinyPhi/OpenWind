/**
 * listEntities ordering and cursor paging against a real Postgres database (no mocks).
 *
 * Issue #1255: the records board needs newest-first. The engine pages with a keyset cursor on
 * (created_at, id); these tests pin that a descending page never
 * repeats or skips a row across a page boundary, including rows created in the same
 * millisecond, that the ascending default is unchanged, that a cursor issued for one order is
 * not honoured for the other, and that a tenant only ever pages its own rows.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq, sql } from "drizzle-orm";
import { db, withTenantContext } from "@platform/db";
import { entityInstances, entityTypes, entityFields } from "@platform/db";
import {
  createEntityType,
  createEntity,
  listEntities,
} from "@platform/entity-engine";
import type { EntityType } from "@platform/entity-engine";

const TENANT_A = "aaaaaaaa-1255-4000-a000-000000000001";
const TENANT_B = "bbbbbbbb-1255-4000-b000-000000000002";

// Seven rows for tenant A: four with distinct times, then three created in the same millisecond.
const BASE_MS = Date.UTC(2026, 0, 1, 12, 0, 0, 0);
const OFFSETS_MS = [0, 1000, 2000, 3000, 4000, 4000, 4000];

let entityType: EntityType;
let idsA: string[] = [];
let idsB: string[] = [];

// Oldest first, ties broken by id: the order the engine's ascending sort defines.
function expectedAscending(rows: { id: string; ms: number }[]): string[] {
  return [...rows]
    .sort((x, y) => x.ms - y.ms || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0))
    .map((r) => r.id);
}

async function pageAll(
  tenantId: string,
  order: "asc" | "desc" | undefined,
  limit: number,
  scopeToUserId?: string,
): Promise<string[]> {
  const seen: string[] = [];
  let cursor: string | undefined;
  for (let guard = 0; guard < 20; guard++) {
    const page = await withTenantContext(tenantId, (tx) =>
      listEntities(tx, tenantId, {
        entityTypeId: entityType.id,
        limit,
        cursor,
        ...(order ? { order } : {}),
        ...(scopeToUserId !== undefined ? { scopeToUserId } : {}),
      }),
    );
    seen.push(...page.data.map((r) => r.id));
    if (!page.nextCursor) return seen;
    cursor = page.nextCursor;
  }
  throw new Error("paging did not terminate");
}

beforeAll(async () => {
  entityType = await createEntityType(db, null, {
    name: `isolation_order_${Date.now()}`,
    plural: "isolation_orders",
    allowCustomFields: true,
  });

  idsA = [];
  for (const offset of OFFSETS_MS) {
    const row = await withTenantContext(TENANT_A, (tx) =>
      createEntity(tx, TENANT_A, { entityTypeId: entityType.id, fields: {} }),
    );
    // Set the creation time directly so the order is deterministic and the same-millisecond
    // rows really share a millisecond bucket.
    await db
      .update(entityInstances)
      .set({ createdAt: new Date(BASE_MS + offset) })
      .where(eq(entityInstances.id, row.id));
    idsA.push(row.id);
  }

  idsB = [];
  for (const offset of [500, 4500]) {
    const row = await withTenantContext(TENANT_B, (tx) =>
      createEntity(tx, TENANT_B, { entityTypeId: entityType.id, fields: {} }),
    );
    await db
      .update(entityInstances)
      .set({ createdAt: new Date(BASE_MS + offset) })
      .where(eq(entityInstances.id, row.id));
    idsB.push(row.id);
  }
});

afterAll(async () => {
  await db
    .delete(entityInstances)
    .where(eq(entityInstances.entityTypeId, entityType.id));
  await db
    .delete(entityFields)
    .where(eq(entityFields.entityTypeId, entityType.id));
  await db.delete(entityTypes).where(eq(entityTypes.id, entityType.id));
});

describe("listEntities — order and cursor paging (#1255)", () => {
  it("returns oldest first by default, unchanged", async () => {
    const rows = idsA.map((id, i) => ({
      id,
      ms: BASE_MS + (OFFSETS_MS[i] ?? 0),
    }));
    const all = await pageAll(TENANT_A, undefined, 100);
    expect(all).toEqual(expectedAscending(rows));
  });

  it("returns newest first with order=desc, the exact reverse of the ascending order", async () => {
    const rows = idsA.map((id, i) => ({
      id,
      ms: BASE_MS + (OFFSETS_MS[i] ?? 0),
    }));
    const all = await pageAll(TENANT_A, "desc", 100);
    expect(all).toEqual(expectedAscending(rows).reverse());
  });

  it("pages newest first with no repeated and no skipped row, across the same-millisecond group", async () => {
    const rows = idsA.map((id, i) => ({
      id,
      ms: BASE_MS + (OFFSETS_MS[i] ?? 0),
    }));
    const expected = expectedAscending(rows).reverse();
    // Page sizes that put a page boundary inside the three same-millisecond rows.
    for (const limit of [1, 2, 3]) {
      const paged = await pageAll(TENANT_A, "desc", limit);
      expect(paged).toEqual(expected);
      expect(new Set(paged).size).toBe(paged.length);
    }
  });

  it("pages oldest first with the same guarantee", async () => {
    const rows = idsA.map((id, i) => ({
      id,
      ms: BASE_MS + (OFFSETS_MS[i] ?? 0),
    }));
    const expected = expectedAscending(rows);
    for (const limit of [1, 2, 3]) {
      expect(await pageAll(TENANT_A, "asc", limit)).toEqual(expected);
    }
  });

  it("ignores a cursor issued for the other order and returns that order's first page", async () => {
    const firstDesc = await withTenantContext(TENANT_A, (tx) =>
      listEntities(tx, TENANT_A, {
        entityTypeId: entityType.id,
        limit: 2,
        order: "desc",
      }),
    );
    expect(firstDesc.nextCursor).not.toBeNull();

    const ascWithDescCursor = await withTenantContext(TENANT_A, (tx) =>
      listEntities(tx, TENANT_A, {
        entityTypeId: entityType.id,
        limit: 2,
        order: "asc",
        ...(firstDesc.nextCursor ? { cursor: firstDesc.nextCursor } : {}),
      }),
    );
    const firstAsc = await withTenantContext(TENANT_A, (tx) =>
      listEntities(tx, TENANT_A, { entityTypeId: entityType.id, limit: 2 }),
    );
    expect(ascWithDescCursor.data.map((r) => r.id)).toEqual(
      firstAsc.data.map((r) => r.id),
    );

    const descWithAscCursor = await withTenantContext(TENANT_A, (tx) =>
      listEntities(tx, TENANT_A, {
        entityTypeId: entityType.id,
        limit: 2,
        order: "desc",
        ...(firstAsc.nextCursor ? { cursor: firstAsc.nextCursor } : {}),
      }),
    );
    expect(descWithAscCursor.data.map((r) => r.id)).toEqual(
      firstDesc.data.map((r) => r.id),
    );
  });

  it("issues an ascending cursor with no order marker, so cursors from before this change still decode", async () => {
    const page = await withTenantContext(TENANT_A, (tx) =>
      listEntities(tx, TENANT_A, { entityTypeId: entityType.id, limit: 1 }),
    );
    const payload = JSON.parse(
      Buffer.from(page.nextCursor ?? "", "base64url").toString("utf-8"),
    ) as Record<string, unknown>;
    expect(Object.keys(payload).sort()).toEqual(["createdAt", "id"]);
  });

  it("never returns another tenant's rows, in either order", async () => {
    for (const order of ["asc", "desc"] as const) {
      const a = await pageAll(TENANT_A, order, 2);
      const b = await pageAll(TENANT_B, order, 2);
      expect(a.filter((id) => idsB.includes(id))).toEqual([]);
      expect(b.filter((id) => idsA.includes(id))).toEqual([]);
      expect(b).toHaveLength(idsB.length);
    }
  });
});

// A cursor holds milliseconds and Postgres keeps microseconds, so these rows all look equal to a cursor.
describe("listEntities — rows created within one millisecond", () => {
  const TENANT = "cccccccc-1255-4000-a000-000000000003";
  const OWNER = "order-owner";
  const OTHER_USER = "other-user";
  const oldestFirst: string[] = [];

  beforeAll(async () => {
    oldestFirst.length = 0;
    const rows = [];
    for (let i = 0; i < 7; i++) {
      rows.push(
        await withTenantContext(TENANT, (tx) =>
          createEntity(tx, TENANT, {
            entityTypeId: entityType.id,
            fields: {},
            createdBy: OWNER,
          }),
        ),
      );
    }
    // Ids run against the creation times, so sorting by millisecond and then id gives a different order.
    const ids = rows
      .map((r) => r.id)
      .sort()
      .reverse();
    for (const [i, id] of ids.entries()) {
      await db
        .update(entityInstances)
        .set({
          createdAt: sql`'2026-01-01T12:00:00.123Z'::timestamptz + ${i * 100} * interval '1 microsecond'`,
        })
        .where(eq(entityInstances.id, id));
      oldestFirst.push(id);
    }
  });

  afterAll(async () => {
    await db
      .delete(entityInstances)
      .where(eq(entityInstances.tenantId, TENANT));
  });

  it.each([
    ["every record", undefined],
    ["one user's records", OWNER],
  ])(
    "pages %s in creation order, with none repeated or skipped",
    async (_name, scopeToUserId) => {
      expect(await pageAll(TENANT, "asc", 2, scopeToUserId)).toEqual(
        oldestFirst,
      );
      expect(await pageAll(TENANT, "desc", 2, scopeToUserId)).toEqual(
        [...oldestFirst].reverse(),
      );
    },
  );

  it("does not leak another user's row timestamp through a crafted cursor", async () => {
    const ownRow = await withTenantContext(TENANT, (tx) =>
      createEntity(tx, TENANT, {
        entityTypeId: entityType.id,
        fields: {},
        createdBy: OTHER_USER,
      }),
    );
    try {
      const victimId = oldestFirst[0];
      expect(victimId).toBeDefined();
      // Crafted cursor with a far-future fallback timestamp pointing at OWNER's row:
      // if the subquery were unscoped, it would resolve victimId's 2026 timestamp and return ownRow.
      const crafted = Buffer.from(
        JSON.stringify({
          createdAt: "2099-01-01T00:00:00.000Z",
          id: victimId,
        }),
      ).toString("base64url");
      const page = await withTenantContext(TENANT, (tx) =>
        listEntities(tx, TENANT, {
          entityTypeId: entityType.id,
          limit: 10,
          order: "asc",
          cursor: crafted,
          scopeToUserId: OTHER_USER,
        }),
      );
      expect(page.data).toEqual([]);
    } finally {
      await db.delete(entityInstances).where(eq(entityInstances.id, ownRow.id));
    }
  });

  it.each([
    [
      "with sourceSlug",
      { sourceSlug: "partner-a", actorId: "service-actor-a" },
      "partner-a",
    ],
    [
      "without sourceSlug",
      { sourceSlug: null, actorId: "service-actor-b" },
      undefined,
    ],
  ] as const)(
    "does not leak another caller's row timestamp through a crafted cursor with serviceScope (%s)",
    async (_label, serviceScope, ownSourceSystem) => {
      const ownRow = await withTenantContext(TENANT, (tx) =>
        createEntity(tx, TENANT, {
          entityTypeId: entityType.id,
          fields: {},
          createdBy: serviceScope.actorId,
          ...(ownSourceSystem !== undefined
            ? {
                sourceSystem: ownSourceSystem,
                externalRef: `ext-own-${serviceScope.actorId}`,
                sourceVersion: "1",
                sourceRevision: 1,
              }
            : {}),
        }),
      );
      const otherServiceRow = await withTenantContext(TENANT, (tx) =>
        createEntity(tx, TENANT, {
          entityTypeId: entityType.id,
          fields: {},
          createdBy: serviceScope.actorId,
          sourceSystem: "partner-b",
          externalRef: `ext-other-${serviceScope.actorId}`,
          sourceVersion: "1",
          sourceRevision: 1,
        }),
      );
      try {
        await db
          .update(entityInstances)
          .set({ createdAt: new Date("2026-01-01T12:00:00.000Z") })
          .where(eq(entityInstances.id, otherServiceRow.id));

        for (const victimId of [oldestFirst[0], otherServiceRow.id]) {
          expect(victimId).toBeDefined();
          const crafted = Buffer.from(
            JSON.stringify({
              createdAt: "2099-01-01T00:00:00.000Z",
              id: victimId,
            }),
          ).toString("base64url");
          const page = await withTenantContext(TENANT, (tx) =>
            listEntities(tx, TENANT, {
              entityTypeId: entityType.id,
              limit: 10,
              order: "asc",
              cursor: crafted,
              serviceScope,
            }),
          );
          expect(page.data).toEqual([]);
        }
      } finally {
        await db
          .delete(entityInstances)
          .where(eq(entityInstances.id, ownRow.id));
        await db
          .delete(entityInstances)
          .where(eq(entityInstances.id, otherServiceRow.id));
      }
    },
  );

  it.each(["asc", "desc"] as const)(
    "never skips remaining same-millisecond rows when the pivot row is soft-deleted (%s)",
    async (order) => {
      const expected =
        order === "desc" ? [...oldestFirst].reverse() : oldestFirst;
      const page1 = await withTenantContext(TENANT, (tx) =>
        listEntities(tx, TENANT, {
          entityTypeId: entityType.id,
          limit: 2,
          order,
        }),
      );
      expect(page1.data.map((r) => r.id)).toEqual(expected.slice(0, 2));
      expect(page1.nextCursor).not.toBeNull();

      const pivotId = expected[1]!;
      const remaining = expected.slice(2);

      await db
        .update(entityInstances)
        .set({ deletedAt: new Date() })
        .where(eq(entityInstances.id, pivotId));
      try {
        const page2 = await withTenantContext(TENANT, (tx) =>
          listEntities(tx, TENANT, {
            entityTypeId: entityType.id,
            limit: 10,
            order,
            ...(page1.nextCursor ? { cursor: page1.nextCursor } : {}),
          }),
        );
        const page2Ids = page2.data.map((r) => r.id);
        expect(page2Ids).not.toContain(pivotId);
        expect(page2Ids.filter((id) => remaining.includes(id))).toEqual(
          remaining,
        );
      } finally {
        await db
          .update(entityInstances)
          .set({ deletedAt: null })
          .where(eq(entityInstances.id, pivotId));
      }
    },
  );
});
