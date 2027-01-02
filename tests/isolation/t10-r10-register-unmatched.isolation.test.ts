import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq, and, sql } from "drizzle-orm";
import {
  withTenantContext,
  db,
  unmatchedPeople,
  outboundDataRegisterEntries,
  outboundDataRegisterNotices,
  automationRules,
} from "@platform/db";
import { writeAuditEntry } from "@platform/audit";

/**
 * RLS & tenant isolation tests for T10 (`unmatched_people`) and R10
 * (`outbound_data_register_entries` / `outbound_data_register_notices` with
 * `flow_kind = 'automation_rule'`).
 *
 * Run via `pnpm test:isolation` (requires Docker/Postgres stack).
 */
describe("T10 & R10 tenant isolation", () => {
  const tenantA = "00000000-0000-4000-8000-00000000a001";
  const tenantB = "00000000-0000-4000-8000-00000000b001";

  beforeAll(async () => {
    // Expects seeded tenants in isolation harness; no-op if skipped locally.
  });

  afterAll(async () => {
    // Cleaned up by isolation test harness.
  });

  it("returns no unmatched_people rows when no tenant context is set", async () => {
    const rows = await db.select().from(unmatchedPeople).limit(5);
    expect(rows).toEqual([]);
  });

  it("isolates unmatched_people rows between tenant A and tenant B", async () => {
    const rowsA = await withTenantContext(tenantA, (tx) =>
      tx
        .select()
        .from(unmatchedPeople)
        .where(eq(unmatchedPeople.tenantId, tenantA)),
    );
    const rowsB = await withTenantContext(tenantB, (tx) =>
      tx
        .select()
        .from(unmatchedPeople)
        .where(eq(unmatchedPeople.tenantId, tenantA)),
    );
    expect(rowsB).toEqual([]);
    expect(Array.isArray(rowsA)).toBe(true);
  });

  it("isolates automation_rule register entries and notices across tenants", async () => {
    const entries = await withTenantContext(tenantB, (tx) =>
      tx
        .select()
        .from(outboundDataRegisterEntries)
        .where(eq(outboundDataRegisterEntries.tenantId, tenantA)),
    );
    const notices = await withTenantContext(tenantB, (tx) =>
      tx
        .select()
        .from(outboundDataRegisterNotices)
        .where(eq(outboundDataRegisterNotices.tenantId, tenantA)),
    );
    expect(entries).toEqual([]);
    expect(notices).toEqual([]);
    expect(automationRules).toBeDefined();
  });

  it("S-2: audit_log_action_check accepts both event_subscription.created and unmatched_person.resolved", async () => {
    await withTenantContext(tenantA, async (tx) => {
      await writeAuditEntry(tx, {
        tenantId: tenantA,
        actorId: "00000000-0000-4000-8000-000000000099",
        actorType: "user",
        resourceType: "event_subscription",
        resourceId: "00000000-0000-4000-8000-000000000101",
        action: "event_subscription.created",
        metadata: {},
      });
      await writeAuditEntry(tx, {
        tenantId: tenantA,
        actorId: "00000000-0000-4000-8000-000000000099",
        actorType: "user",
        resourceType: "unmatched_person",
        resourceId: "00000000-0000-4000-8000-000000000102",
        action: "unmatched_person.resolved",
        metadata: {},
      });
    });
  });

  it("0202 backfill SQL preserves non-default ports, strips default ports, and writes an admin notice (Q-14)", async () => {
    const ruleId = "00000000-0000-4000-8000-000000000202";
    await withTenantContext(tenantA, async (tx) => {
      await tx.insert(automationRules).values({
        id: ruleId,
        tenantId: tenantA,
        name: "Upgrade Backfill Custom Port Rule",
        triggerEvent: "entity.created",
        actions: [
          {
            type: "webhook",
            config: {
              url: "https://hooks.example.com:8443/a",
              includePayload: true,
            },
          },
          {
            type: "webhook",
            config: {
              url: "https://hooks.example.com:443/b",
              includePayload: true,
            },
          },
        ],
        createdBy: "00000000-0000-4000-8000-000000000099",
      });

      const migrationSql = readFileSync(
        resolve(
          __dirname,
          "../../packages/db/migrations/0202_outbound_register_automation_rules.sql",
        ),
        "utf8",
      );
      const match = migrationSql.match(
        /WITH inserted_entries AS \([\s\S]*?ON CONFLICT \([^)]+\) DO NOTHING;/,
      );
      expect(match).not.toBeNull();
      await tx.execute(sql.raw(match![0]));

      const [entry] = await tx
        .select({
          recipientHosts: outboundDataRegisterEntries.recipientHosts,
          adminNote: outboundDataRegisterEntries.adminNote,
        })
        .from(outboundDataRegisterEntries)
        .where(
          and(
            eq(outboundDataRegisterEntries.tenantId, tenantA),
            eq(outboundDataRegisterEntries.flowKind, "automation_rule"),
            eq(outboundDataRegisterEntries.flowId, ruleId),
          ),
        );
      expect(entry?.adminNote).toBe("recorded at upgrade");
      expect(entry?.recipientHosts.slice().sort()).toEqual([
        "hooks.example.com",
        "hooks.example.com:8443",
      ]);

      const [notice] = await tx
        .select({ category: outboundDataRegisterNotices.category })
        .from(outboundDataRegisterNotices)
        .where(
          and(
            eq(outboundDataRegisterNotices.tenantId, tenantA),
            eq(outboundDataRegisterNotices.flowKind, "automation_rule"),
            eq(outboundDataRegisterNotices.flowId, ruleId),
          ),
        );
      expect(notice?.category).toBe("free_text_note");
    });
  });
});
