import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  withTenantContext,
  registeredServices,
  workflows,
  entityTypes,
} from "@platform/db";
import { randomUUID } from "node:crypto";

/**
 * Integration Contract Phase 1 isolation tests (T6, #1603; R15).
 * Verifies RLS and tenant scoping on columns added in migrations 0193-0195:
 *   - registered_services.source_slug_transferred_at (0193)
 *   - workflows.copied_fields (0194)
 *   - registered_services ignored_source_updates_count / revision_conflict_count / last_source_update_at (0195)
 */
describe("integration contract Phase 1 — tenant isolation (RLS)", () => {
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const svcAId = randomUUID();
  const svcBId = randomUUID();
  const etAId = randomUUID();
  const wfAId = randomUUID();

  beforeAll(async () => {
    await withTenantContext(tenantA, async (tx) => {
      await tx.insert(registeredServices).values({
        id: svcAId,
        tenantId: tenantA,
        name: "AssetFlow A",
        sourceSlug: "assetflow",
        contactEmail: "ops-a@example.com",
        status: "active",
        sourceSlugTransferredAt: new Date("2026-12-26T10:00:00Z"),
        ignoredSourceUpdatesCount: 3,
        revisionConflictCount: 1,
      });
      await tx.insert(entityTypes).values({
        id: etAId,
        tenantId: tenantA,
        name: "contract_test_a",
        plural: "contract_tests_a",
      });
      await tx.insert(workflows).values({
        id: wfAId,
        tenantId: tenantA,
        entityTypeId: etAId,
        name: "Contract WF A",
        initialState: "open",
        copiedFields: ["asset_name"],
      });
    });

    await withTenantContext(tenantB, async (tx) => {
      await tx.insert(registeredServices).values({
        id: svcBId,
        tenantId: tenantB,
        name: "AssetFlow B",
        sourceSlug: "assetflow",
        contactEmail: "ops-b@example.com",
        status: "active",
      });
    });
  });

  afterAll(async () => {
    await withTenantContext(tenantA, async (tx) => {
      await tx
        .delete(workflows)
        .where(and(eq(workflows.id, wfAId), eq(workflows.tenantId, tenantA)));
      await tx
        .delete(entityTypes)
        .where(
          and(eq(entityTypes.id, etAId), eq(entityTypes.tenantId, tenantA)),
        );
      await tx
        .delete(registeredServices)
        .where(
          and(
            eq(registeredServices.id, svcAId),
            eq(registeredServices.tenantId, tenantA),
          ),
        );
    });
    await withTenantContext(tenantB, async (tx) => {
      await tx
        .delete(registeredServices)
        .where(
          and(
            eq(registeredServices.id, svcBId),
            eq(registeredServices.tenantId, tenantB),
          ),
        );
    });
  });

  it("prevents tenant B from reading tenant A's sourceSlugTransferredAt or update counters", async () => {
    const rows = await withTenantContext(tenantB, (tx) =>
      tx
        .select({
          id: registeredServices.id,
          sourceSlugTransferredAt: registeredServices.sourceSlugTransferredAt,
          ignoredSourceUpdatesCount:
            registeredServices.ignoredSourceUpdatesCount,
          revisionConflictCount: registeredServices.revisionConflictCount,
        })
        .from(registeredServices)
        .where(eq(registeredServices.id, svcAId)),
    );
    expect(rows).toHaveLength(0);
  });

  it("allows tenant A and tenant B to use the same sourceSlug independently", async () => {
    const [a] = await withTenantContext(tenantA, (tx) =>
      tx
        .select({
          sourceSlug: registeredServices.sourceSlug,
          ignoredSourceUpdatesCount:
            registeredServices.ignoredSourceUpdatesCount,
          revisionConflictCount: registeredServices.revisionConflictCount,
        })
        .from(registeredServices)
        .where(eq(registeredServices.id, svcAId)),
    );
    const [b] = await withTenantContext(tenantB, (tx) =>
      tx
        .select({
          sourceSlug: registeredServices.sourceSlug,
          ignoredSourceUpdatesCount:
            registeredServices.ignoredSourceUpdatesCount,
          revisionConflictCount: registeredServices.revisionConflictCount,
        })
        .from(registeredServices)
        .where(eq(registeredServices.id, svcBId)),
    );
    expect(a?.sourceSlug).toBe("assetflow");
    expect(a?.ignoredSourceUpdatesCount).toBe(3);
    expect(b?.sourceSlug).toBe("assetflow");
    expect(b?.ignoredSourceUpdatesCount).toBe(0);
  });

  it("prevents tenant B from reading or modifying tenant A's workflows.copied_fields", async () => {
    const read = await withTenantContext(tenantB, (tx) =>
      tx
        .select({ id: workflows.id, copiedFields: workflows.copiedFields })
        .from(workflows)
        .where(eq(workflows.id, wfAId)),
    );
    expect(read).toHaveLength(0);

    const updated = await withTenantContext(tenantB, (tx) =>
      tx
        .update(workflows)
        .set({ copiedFields: ["tampered"] })
        .where(eq(workflows.id, wfAId))
        .returning({ id: workflows.id }),
    );
    expect(updated).toHaveLength(0);
  });
});
