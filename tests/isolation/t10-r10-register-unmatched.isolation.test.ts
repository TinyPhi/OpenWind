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

      await tx.execute(sql`
        WITH inserted_entries AS (
          INSERT INTO "outbound_data_register_entries" (
            "tenant_id",
            "flow_kind",
            "flow_id",
            "automation_rule_id",
            "recipient_name",
            "recipient_hosts",
            "categories",
            "data_subjects",
            "purpose",
            "receiver_keeps_copy",
            "admin_note",
            "status",
            "created_by",
            "created_by_kind"
          )
          SELECT
            r."tenant_id",
            'automation_rule',
            r."id",
            r."id",
            left(btrim(r."name"), 200),
            array_agg(DISTINCT
              COALESCE(
                NULLIF(
                  CASE
                    WHEN lower(act->'config'->>'url') LIKE 'http://%' THEN regexp_replace(
                      lower(substring(act->'config'->>'url' FROM '^[a-zA-Z]+://(?:[^/@?#]+@)?([^/?#]+)')),
                      ':80$',
                      ''
                    )
                    WHEN lower(act->'config'->>'url') LIKE 'https://%' THEN regexp_replace(
                      lower(substring(act->'config'->>'url' FROM '^[a-zA-Z]+://(?:[^/@?#]+@)?([^/?#]+)')),
                      ':443$',
                      ''
                    )
                    ELSE lower(substring(act->'config'->>'url' FROM '^[a-zA-Z]+://(?:[^/@?#]+@)?([^/?#]+)'))
                  END,
                  ''
                ),
                'unknown'
              )
            ),
            ARRAY['free_text_note'],
            ARRAY['The tenant''s users; may include anyone the text names (customers, vendors, other third parties)'],
            'Syncing work-item notes back to the source system',
            true,
            'recorded at upgrade',
            'active',
            'system:upgrade',
            'service'
          FROM "automation_rules" r,
            LATERAL jsonb_array_elements(r."actions") AS act
          WHERE r."id" = ${ruleId}
            AND act->>'type' = 'webhook'
            AND COALESCE((act->'config'->>'includePayload')::boolean, false) = true
          GROUP BY r."tenant_id", r."id", r."name"
          RETURNING "tenant_id", "flow_kind", "flow_id"
        )
        INSERT INTO "outbound_data_register_notices" (
          "tenant_id",
          "flow_kind",
          "flow_id",
          "category"
        )
        SELECT "tenant_id", "flow_kind", "flow_id", 'free_text_note'
        FROM inserted_entries
        ON CONFLICT ("tenant_id", "flow_kind", "flow_id", "category") DO NOTHING
      `);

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
