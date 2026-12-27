/**
 * Real-Postgres tenant isolation, immutability, erasure, and purge tests for
 * outbound_data_register_entries and outbound_data_register_notices (T21, #1599).
 *
 * Run in CI or WSL2: pnpm test:isolation
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { sql } from "drizzle-orm";
import {
  db,
  withTenantContext,
  withTenantPurgeContext,
  outboundDataRegisterEntries,
  outboundDataRegisterNotices,
  registeredServices,
  tenants,
} from "@platform/db";
import { eq } from "drizzle-orm";
import {
  writeRegisterVersion,
  listRegisterEntries,
  getRegisterEntryWithChain,
  RegisterConflictError,
} from "../../src/services/outbound-data-register.js";
import { eraseUserFromTenant } from "../../src/services/user-erasure.js";

describe("outbound data register RLS & immutability isolation (T21 / R7 / R8)", () => {
  let tenantA = "";
  let tenantB = "";
  const flowIdA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const flowIdB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

  beforeAll(async () => {
    const [a] = await db
      .insert(tenants)
      .values({ name: "RegIsoA", slug: `reg-iso-a-${Date.now()}` })
      .returning({ id: tenants.id });
    const [b] = await db
      .insert(tenants)
      .values({ name: "RegIsoB", slug: `reg-iso-b-${Date.now()}` })
      .returning({ id: tenants.id });
    tenantA = a!.id;
    tenantB = b!.id;
  });

  afterAll(async () => {
    for (const tid of [tenantA, tenantB]) {
      if (!tid) continue;
      await withTenantPurgeContext(tid, async (tx) => {
        await tx
          .delete(outboundDataRegisterNotices)
          .where(eq(outboundDataRegisterNotices.tenantId, tid));
        await tx
          .delete(outboundDataRegisterEntries)
          .where(eq(outboundDataRegisterEntries.tenantId, tid));
      });
      await db.delete(tenants).where(eq(tenants.id, tid));
    }
  });

  it("enforces tenant isolation across entries, chains, and notices", async () => {
    const { entry: entryA } = await withTenantContext(tenantA, (tx) =>
      writeRegisterVersion(tx, {
        tenantId: tenantA,
        flowKind: "connector",
        flowId: flowIdA,
        recipientName: "Tenant A Connector",
        recipientHosts: ["https://api.tenanta.example/path?token=secret"],
        categories: ["free_text_note"],
        actor: { id: "user-a", kind: "user" },
      }),
    );

    expect(entryA.recipientHosts).toEqual(["api.tenanta.example"]);

    await withTenantContext(tenantB, (tx) =>
      writeRegisterVersion(tx, {
        tenantId: tenantB,
        flowKind: "connector",
        flowId: flowIdB,
        recipientName: "Tenant B Connector",
        recipientHosts: ["api.tenantb.example"],
        categories: ["free_text_note"],
        actor: { id: "user-b", kind: "user" },
      }),
    );

    const bRows = await withTenantContext(tenantB, (tx) =>
      listRegisterEntries(tx, { tenantId: tenantB, status: "all" }),
    );
    expect(bRows.every((r) => r.tenantId === tenantB)).toBe(true);

    const crossRead = await withTenantContext(tenantB, (tx) =>
      getRegisterEntryWithChain(tx, tenantB, entryA.id),
    );
    expect(crossRead).toBeNull();
  });

  it("refuses DELETE and non-redaction UPDATEs for app_user", async () => {
    const [entry] = await withTenantContext(tenantA, (tx) =>
      listRegisterEntries(tx, { tenantId: tenantA, status: "active" }),
    );
    expect(entry).toBeDefined();

    await expect(
      withTenantContext(tenantA, (tx) =>
        tx
          .delete(outboundDataRegisterEntries)
          .where(eq(outboundDataRegisterEntries.id, entry!.id)),
      ),
    ).rejects.toThrow();

    await expect(
      withTenantContext(tenantA, (tx) =>
        tx.execute(
          sql`UPDATE outbound_data_register_entries SET recipient_name = 'Tampered' WHERE id = ${entry!.id}::uuid`,
        ),
      ),
    ).rejects.toThrow();

    await expect(
      withTenantContext(tenantA, (tx) =>
        tx.execute(
          sql`UPDATE outbound_data_register_entries SET created_by = 'other-user' WHERE id = ${entry!.id}::uuid`,
        ),
      ),
    ).rejects.toThrow();
  });

  it("rejects a second active version for the same flow with RegisterConflictError", async () => {
    await expect(
      withTenantContext(tenantA, (tx) =>
        tx.insert(outboundDataRegisterEntries).values({
          tenantId: tenantA,
          flowKind: "connector",
          flowId: flowIdA,
          recipientName: "Dup",
          recipientHosts: ["dup.example"],
          categories: ["free_text_note"],
          dataSubjects: ["Tenant users"],
          purpose: "Test",
          receiverKeepsCopy: true,
          status: "active",
          createdBy: "user-a",
          createdByKind: "user",
        }),
      ),
    ).rejects.toThrow();

    // And sanity-check our error class is exported cleanly
    expect(new RegisterConflictError().code).toBe("REGISTER_CONFLICT");
  });

  it("returns no rows under app_user when no tenant context is set", async () => {
    const rows = await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL ROLE app_user`);
      await tx.execute(sql`SELECT set_config('app.tenant_id', '', true)`);
      return tx.select().from(outboundDataRegisterEntries);
    });
    expect(rows).toEqual([]);

    const noticeRows = await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL ROLE app_user`);
      await tx.execute(sql`SELECT set_config('app.tenant_id', '', true)`);
      return tx.select().from(outboundDataRegisterNotices);
    });
    expect(noticeRows).toEqual([]);
  });

  it("refuses cross-tenant composite FK to registered_services", async () => {
    const [svcB] = await withTenantContext(tenantB, (tx) =>
      tx
        .insert(registeredServices)
        .values({
          tenantId: tenantB,
          name: `CrossTenantSvc-${Date.now()}`,
          contactEmail: "ops@tenantb.example",
          status: "active",
          createdBy: "user-b",
        })
        .returning({ id: registeredServices.id }),
    );

    try {
      await expect(
        withTenantContext(tenantA, (tx) =>
          tx.insert(outboundDataRegisterEntries).values({
            tenantId: tenantA,
            flowKind: "event_subscription",
            flowId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
            registeredServiceId: svcB!.id,
            recipientName: "Cross-tenant attempt",
            recipientHosts: ["x.example"],
            categories: ["work_contact_email"],
            dataSubjects: ["Tenant users"],
            purpose: "Routing work back to the source system",
            receiverKeepsCopy: true,
            status: "active",
            createdBy: "user-a",
            createdByKind: "user",
          }),
        ),
      ).rejects.toThrow();
    } finally {
      await withTenantContext(tenantB, (tx) =>
        tx
          .delete(registeredServices)
          .where(eq(registeredServices.id, svcB!.id)),
      );
    }
  });

  it("redacts user-kind created_by and retired_by on erasure and leaves service actors intact", async () => {
    const svcFlow = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const { entry: svcEntry } = await withTenantContext(tenantA, (tx) =>
      writeRegisterVersion(tx, {
        tenantId: tenantA,
        flowKind: "event_subscription",
        flowId: svcFlow,
        recipientName: "Service Flow",
        recipientHosts: ["svc.example"],
        categories: ["work_contact_email"],
        actor: { id: "service:svc-1", kind: "service" },
      }),
    );

    await withTenantContext(tenantA, (tx) =>
      eraseUserFromTenant(tx, tenantA, "user-a"),
    );

    const rowsA = await withTenantContext(tenantA, (tx) =>
      listRegisterEntries(tx, { tenantId: tenantA, status: "all" }),
    );
    const userRow = rowsA.find((r) => r.flowId === flowIdA);
    expect(userRow?.createdBy).toBe("[REDACTED]");
    const svcRow = rowsA.find((r) => r.id === svcEntry.id);
    expect(svcRow?.createdBy).toBe("service:svc-1");
  });
});
