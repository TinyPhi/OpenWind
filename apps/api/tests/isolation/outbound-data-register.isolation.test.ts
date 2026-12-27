/**
 * Real-Postgres tenant isolation, RLS, grant, trigger, erasure, purge and
 * concurrency tests for the outbound personal-data register (integration contract
 * T21, #1599, docs/specs/outbound-personal-data-register.md R1–R8).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import {
  db,
  tenants,
  connectorDefinitions,
  connectorCredentials,
  registeredServices,
  outboundDataRegisterEntries,
  outboundDataRegisterNotices,
  withTenantContext,
  withTenantPurgeContext,
} from "@platform/db";
import {
  writeRegisterEntry,
  versionRegisterEntry,
  retireRegisterEntry,
  listRegisterEntries,
  getRegisterEntryWithChain,
  type DataRegisterError,
} from "../../src/services/outbound-data-register/service.js";
import {
  checkPayloadCoverage,
  includeNoticeCategory,
} from "../../src/services/outbound-data-register/coverage.js";
import { eraseUserFromTenant } from "../../src/services/user-erasure.js";

const SUFFIX = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

let tenantAId: string;
let tenantBId: string;
let connectorDefId: string;
let connAId: string;
let connBId: string;
let serviceBId: string;

describe("outbound personal-data register — real Postgres isolation & invariants (#1599)", () => {
  beforeAll(async () => {
    const [tA] = await db
      .insert(tenants)
      .values({ name: "Register Tenant A", slug: `reg-a-${SUFFIX}` })
      .returning({ id: tenants.id });
    const [tB] = await db
      .insert(tenants)
      .values({ name: "Register Tenant B", slug: `reg-b-${SUFFIX}` })
      .returning({ id: tenants.id });
    tenantAId = tA!.id;
    tenantBId = tB!.id;

    const [def] = await db
      .insert(connectorDefinitions)
      .values({
        slug: `reg-conn-${SUFFIX}`,
        name: "Register Test Connector",
        version: "0.0.1",
        category: "other",
        allowedHosts: ["hooks.example.invalid"],
      })
      .returning({ id: connectorDefinitions.id });
    connectorDefId = def!.id;

    const [cA] = await db
      .insert(connectorCredentials)
      .values({ tenantId: tenantAId, connectorId: connectorDefId })
      .returning({ id: connectorCredentials.id });
    const [cB] = await db
      .insert(connectorCredentials)
      .values({ tenantId: tenantBId, connectorId: connectorDefId })
      .returning({ id: connectorCredentials.id });
    connAId = cA!.id;
    connBId = cB!.id;

    const [sB] = await db
      .insert(registeredServices)
      .values({
        tenantId: tenantBId,
        name: "Service B",
        contactEmail: "ops@b.example.invalid",
        status: "active",
      })
      .returning({ id: registeredServices.id });
    serviceBId = sB!.id;
  });

  afterAll(async () => {
    for (const tid of [tenantAId, tenantBId]) {
      await withTenantPurgeContext(tid, async (tx) => {
        await tx
          .delete(outboundDataRegisterNotices)
          .where(eq(outboundDataRegisterNotices.tenantId, tid));
        await tx
          .delete(outboundDataRegisterEntries)
          .where(eq(outboundDataRegisterEntries.tenantId, tid));
      });
    }
    await db
      .delete(connectorCredentials)
      .where(eq(connectorCredentials.connectorId, connectorDefId));
    await db
      .delete(connectorDefinitions)
      .where(eq(connectorDefinitions.id, connectorDefId));
    await db.delete(tenants).where(eq(tenants.id, tenantAId));
    await db.delete(tenants).where(eq(tenants.id, tenantBId));
  });

  it("returns no rows under app_user when no app.tenant_id context is set", async () => {
    const flowId = crypto.randomUUID();
    await withTenantContext(tenantAId, (tx) =>
      writeRegisterEntry(tx, {
        tenantId: tenantAId,
        flowKind: "event_subscription",
        flowId,
        recipientName: "Sub A",
        recipientHosts: ["https://sub-a.example.invalid/hook?token=secret"],
        categories: ["work_contact_email"],
        actorId: "admin-a",
        actorKind: "user",
      }),
    );

    const rows = await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL ROLE app_user`);
      await tx.execute(sql`SELECT set_config('app.tenant_id', '', true)`);
      return tx.select().from(outboundDataRegisterEntries);
    });
    expect(rows).toEqual([]);
  });

  it("isolates list, chain lookup and notices across tenants", async () => {
    const flowB = crypto.randomUUID();
    const entryB = await withTenantContext(tenantBId, (tx) =>
      writeRegisterEntry(tx, {
        tenantId: tenantBId,
        flowKind: "event_subscription",
        flowId: flowB,
        recipientName: "Sub B",
        recipientHosts: ["sub-b.example.invalid"],
        categories: ["work_contact_email"],
        actorId: "admin-b",
        actorKind: "user",
      }),
    );

    const listA = await withTenantContext(tenantAId, (tx) =>
      listRegisterEntries(tx, { tenantId: tenantAId, status: "all" }),
    );
    expect(listA.some((e) => e.id === entryB.id)).toBe(false);

    const chainFromA = await withTenantContext(tenantAId, (tx) =>
      getRegisterEntryWithChain(tx, tenantAId, entryB.id),
    );
    expect(chainFromA).toBeNull();
  });

  it("refuses cross-tenant composite FK references", async () => {
    await expect(
      withTenantContext(tenantAId, (tx) =>
        writeRegisterEntry(tx, {
          tenantId: tenantAId,
          flowKind: "connector",
          flowId: crypto.randomUUID(),
          connectorInstallationId: connBId,
          recipientName: "Bad FK",
          recipientHosts: ["bad.example.invalid"],
          categories: ["free_text_note"],
          actorId: "admin-a",
          actorKind: "user",
        }),
      ),
    ).rejects.toThrow();

    await expect(
      withTenantContext(tenantAId, (tx) =>
        writeRegisterEntry(tx, {
          tenantId: tenantAId,
          flowKind: "event_subscription",
          flowId: crypto.randomUUID(),
          registeredServiceId: serviceBId,
          recipientName: "Bad Service FK",
          recipientHosts: ["bad.example.invalid"],
          categories: ["work_contact_email"],
          actorId: "admin-a",
          actorKind: "user",
        }),
      ),
    ).rejects.toThrow();
  });

  it("enforces app_user grants, retired-row immutability, and FK ON DELETE SET NULL", async () => {
    const entry = await withTenantContext(tenantAId, (tx) =>
      writeRegisterEntry(tx, {
        tenantId: tenantAId,
        flowKind: "connector",
        flowId: connAId,
        connectorInstallationId: connAId,
        recipientName: "Conn A",
        recipientHosts: ["hooks.example.invalid"],
        categories: ["free_text_note"],
        actorId: "admin-erase-me",
        actorKind: "user",
      }),
    );

    // Verify effective privileges directly, independent of which role ran the migration
    const [privs] = await db.execute<{
      can_delete: boolean;
      can_update_recipient: boolean;
      can_update_created_by: boolean;
    }>(sql`
      SELECT
        has_table_privilege('app_user', 'outbound_data_register_entries', 'DELETE') AS can_delete,
        has_column_privilege('app_user', 'outbound_data_register_entries', 'recipient_name', 'UPDATE') AS can_update_recipient,
        has_column_privilege('app_user', 'outbound_data_register_entries', 'created_by', 'UPDATE') AS can_update_created_by
    `);
    expect(privs).toEqual({
      can_delete: false,
      can_update_recipient: false,
      can_update_created_by: true,
    });

    // app_user cannot DELETE entries
    await expect(
      withTenantContext(tenantAId, (tx) =>
        tx
          .delete(outboundDataRegisterEntries)
          .where(eq(outboundDataRegisterEntries.id, entry.id)),
      ),
    ).rejects.toThrow();

    // Retire the entry
    await withTenantContext(tenantAId, (tx) =>
      retireRegisterEntry(tx, {
        tenantId: tenantAId,
        flowKind: "connector",
        flowId: connAId,
        actorId: "admin-erase-me",
        actorKind: "user",
        reason: "flow_deleted",
      }),
    );

    // Ordinary UPDATE of a retired row is refused
    await expect(
      withTenantContext(tenantAId, (tx) =>
        tx
          .update(outboundDataRegisterEntries)
          .set({ retireReason: "no_personal_data" })
          .where(eq(outboundDataRegisterEntries.id, entry.id)),
      ),
    ).rejects.toThrow();

    // Deleting the connector installation clears only the FK column; entry survives
    await withTenantContext(tenantAId, (tx) =>
      tx
        .delete(connectorCredentials)
        .where(eq(connectorCredentials.id, connAId)),
    );
    const [afterDelete] = await withTenantContext(tenantAId, (tx) =>
      tx
        .select()
        .from(outboundDataRegisterEntries)
        .where(eq(outboundDataRegisterEntries.id, entry.id)),
    );
    expect(afterDelete).toBeDefined();
    expect(afterDelete?.connectorInstallationId).toBeNull();
    expect(afterDelete?.status).toBe("retired");
  });

  it("enforces one active entry per flow with 409 REGISTER_CONFLICT", async () => {
    const flowId = crypto.randomUUID();
    await withTenantContext(tenantAId, (tx) =>
      writeRegisterEntry(tx, {
        tenantId: tenantAId,
        flowKind: "event_subscription",
        flowId,
        recipientName: "Sub Conflict",
        recipientHosts: ["conflict.example.invalid"],
        categories: ["work_contact_email"],
        actorId: "admin-a",
        actorKind: "user",
      }),
    );

    await expect(
      withTenantContext(tenantAId, (tx) =>
        writeRegisterEntry(tx, {
          tenantId: tenantAId,
          flowKind: "event_subscription",
          flowId,
          recipientName: "Sub Conflict 2",
          recipientHosts: ["conflict.example.invalid"],
          categories: ["work_contact_email"],
          actorId: "admin-a",
          actorKind: "user",
        }),
      ),
    ).rejects.toMatchObject({
      code: "REGISTER_CONFLICT",
    } satisfies Partial<DataRegisterError>);
  });

  it("withholds uncovered categories, deduplicates notices, and supports include", async () => {
    const flowId = crypto.randomUUID();
    await withTenantContext(tenantAId, (tx) =>
      writeRegisterEntry(tx, {
        tenantId: tenantAId,
        flowKind: "event_subscription",
        flowId,
        recipientName: "Sub Coverage",
        recipientHosts: ["cov.example.invalid"],
        categories: ["work_contact_email"],
        actorId: "admin-a",
        actorKind: "user",
      }),
    );

    const first = await withTenantContext(tenantAId, (tx) =>
      checkPayloadCoverage(tx, {
        tenantId: tenantAId,
        flowKind: "event_subscription",
        flowId,
        eventType: "work_item.transitioned",
        payload: { evidenceLinkUrl: "https://files.example.com/1" },
      }),
    );
    expect(first.payload["evidenceLinkUrl"]).toBeNull();
    expect(first.withheld).toEqual([
      {
        category: "evidence_link_url",
        count: 1,
        label: "withheld: evidence_link_url",
      },
    ]);
    expect(first.newlyNotifiedCategories).toEqual(["evidence_link_url"]);

    // Second payload writes no duplicate notice
    const second = await withTenantContext(tenantAId, (tx) =>
      checkPayloadCoverage(tx, {
        tenantId: tenantAId,
        flowKind: "event_subscription",
        flowId,
        eventType: "work_item.transitioned",
        payload: { evidenceLinkUrl: "https://files.example.com/2" },
      }),
    );
    expect(second.newlyNotifiedCategories).toEqual([]);

    const [notice] = await withTenantContext(tenantAId, (tx) =>
      tx
        .select()
        .from(outboundDataRegisterNotices)
        .where(
          and(
            eq(outboundDataRegisterNotices.tenantId, tenantAId),
            eq(outboundDataRegisterNotices.flowId, flowId),
          ),
        ),
    );
    expect(notice).toBeDefined();

    // Cross-tenant include fails with NOTICE_NOT_FOUND (404)
    await expect(
      withTenantContext(tenantBId, (tx) =>
        includeNoticeCategory(tx, {
          tenantId: tenantBId,
          noticeId: notice!.id,
          actorUserId: "admin-b",
        }),
      ),
    ).rejects.toMatchObject({
      code: "NOTICE_NOT_FOUND",
    } satisfies Partial<DataRegisterError>);

    // Same-tenant admin include writes new version and deletes notice
    const updated = await withTenantContext(tenantAId, (tx) =>
      includeNoticeCategory(tx, {
        tenantId: tenantAId,
        noticeId: notice!.id,
        actorUserId: "admin-a",
      }),
    );
    expect(updated.categories).toContain("evidence_link_url");
    expect(updated.supersedesId).not.toBeNull();

    const remainingNotices = await withTenantContext(tenantAId, (tx) =>
      tx
        .select()
        .from(outboundDataRegisterNotices)
        .where(eq(outboundDataRegisterNotices.id, notice!.id)),
    );
    expect(remainingNotices).toHaveLength(0);
  });

  it("redacts user-kind actors on erasure and leaves service: actors untouched", async () => {
    const flowUser = crypto.randomUUID();
    const flowSvc = crypto.randomUUID();
    const targetUser = `erase-target-${SUFFIX}`;

    const userEntry = await withTenantContext(tenantAId, (tx) =>
      writeRegisterEntry(tx, {
        tenantId: tenantAId,
        flowKind: "event_subscription",
        flowId: flowUser,
        recipientName: "User Flow",
        recipientHosts: ["u.example.invalid"],
        categories: ["work_contact_email"],
        actorId: targetUser,
        actorKind: "user",
      }),
    );
    await withTenantContext(tenantAId, (tx) =>
      versionRegisterEntry(tx, {
        tenantId: tenantAId,
        flowKind: "event_subscription",
        flowId: flowUser,
        categories: ["work_contact_email", "free_text_note"],
        actorId: targetUser,
        actorKind: "user",
      }),
    );
    const svcEntry = await withTenantContext(tenantAId, (tx) =>
      writeRegisterEntry(tx, {
        tenantId: tenantAId,
        flowKind: "event_subscription",
        flowId: flowSvc,
        recipientName: "Svc Flow",
        recipientHosts: ["s.example.invalid"],
        categories: ["work_contact_email"],
        actorId: "service:12345",
        actorKind: "service",
      }),
    );

    await withTenantContext(tenantAId, (tx) =>
      eraseUserFromTenant(tx, tenantAId, targetUser),
    );

    const [retiredAfter] = await withTenantContext(tenantAId, (tx) =>
      tx
        .select()
        .from(outboundDataRegisterEntries)
        .where(eq(outboundDataRegisterEntries.id, userEntry.id)),
    );
    expect(retiredAfter?.createdBy).toBe("[REDACTED]");
    expect(retiredAfter?.retiredBy).toBe("[REDACTED]");

    const [svcAfter] = await withTenantContext(tenantAId, (tx) =>
      tx
        .select()
        .from(outboundDataRegisterEntries)
        .where(eq(outboundDataRegisterEntries.id, svcEntry.id)),
    );
    expect(svcAfter?.createdBy).toBe("service:12345");
  });
});
