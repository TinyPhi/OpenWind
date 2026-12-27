/**
 * Per-user erasure redacts the user's id inside schedule rule templates (#1713). The column
 * coverage guard cannot see inside jsonb, so this covers it. Real database, real functions.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq, inArray } from "drizzle-orm";
import {
  db,
  entityTypes,
  scheduleRules,
  tenantPackVersions,
  tenants,
  withTenantContext,
} from "@platform/db";
import { collectUserDataBundle } from "@platform/entity-engine";
import { scheduleRuleContentHash } from "@platform/scheduler";
import { eraseUserFromTenant } from "../../src/services/user-erasure.js";

const TENANT = "aaaaaaaa-1713-4000-a000-0000000000e1";
const BYSTANDER = "bbbbbbbb-1713-4000-b000-0000000000e2";
const TARGET = "u-1713-target";
const OTHER = "u-1713-other";
const PACK = "pack-1713";

type Rule = typeof scheduleRules.$inferSelect;
const entityTypeIds: Record<string, string> = {};

async function seedRule(
  tenantId: string,
  name: string,
  assignedTo: string,
  extra: { deletedAt?: Date } = {},
): Promise<Rule> {
  const [rule] = await db
    .insert(scheduleRules)
    .values({
      tenantId,
      name,
      cronExpr: "0 9 1 * *",
      entityTypeId: entityTypeIds[tenantId]!,
      template: { title: name, due_days: 3, remark: "r", assignedTo },
      createdBy: OTHER,
      ...extra,
    })
    .returning();
  return rule!;
}

async function ruleByName(tenantId: string, name: string): Promise<Rule> {
  const rows = await db
    .select()
    .from(scheduleRules)
    .where(eq(scheduleRules.tenantId, tenantId));
  return rows.find((r) => r.name === name)!;
}

const assigneeOf = (rule: Rule): string =>
  (rule.template as { assignedTo: string }).assignedTo;

async function hashes(tenantId: string): Promise<Record<string, string>> {
  const [row] = await db
    .select({ rowHashes: tenantPackVersions.rowHashes })
    .from(tenantPackVersions)
    .where(eq(tenantPackVersions.tenantId, tenantId));
  return row!.rowHashes;
}

async function cleanup(): Promise<void> {
  const ids = [TENANT, BYSTANDER];
  await db.delete(scheduleRules).where(inArray(scheduleRules.tenantId, ids));
  await db
    .delete(tenantPackVersions)
    .where(inArray(tenantPackVersions.tenantId, ids));
  await db.delete(entityTypes).where(inArray(entityTypes.tenantId, ids));
  await db.delete(tenants).where(inArray(tenants.id, ids));
}

let exported: Record<string, unknown>[] = [];

beforeAll(async () => {
  for (const tenantId of [TENANT, BYSTANDER]) {
    await db
      .insert(tenants)
      .values({
        id: tenantId,
        name: `#1713 ${tenantId}`,
        slug: `erasure-1713-${tenantId}`,
      })
      .onConflictDoNothing();
    const [type] = await db
      .insert(entityTypes)
      .values({ tenantId, name: "thing_1713", plural: "things_1713" })
      .returning({ id: entityTypes.id });
    entityTypeIds[tenantId] = type!.id;
  }

  const clean = await seedRule(TENANT, "pack clean", TARGET);
  const edited = await seedRule(TENANT, "pack edited", TARGET);
  await seedRule(TENANT, "hand made", TARGET);
  await seedRule(TENANT, "deleted", TARGET, { deletedAt: new Date() });
  await seedRule(TENANT, "someone else", OTHER);
  const inFields = await seedRule(TENANT, "in fields", OTHER);
  await db
    .update(scheduleRules)
    .set({
      template: {
        ...(inFields.template as Record<string, unknown>),
        fields: { reviewer: TARGET, watchers: [OTHER, TARGET] },
      },
    })
    .where(eq(scheduleRules.id, inFields.id));
  await seedRule(BYSTANDER, "bystander", TARGET);
  await db.insert(tenantPackVersions).values({
    tenantId: TENANT,
    packId: PACK,
    appliedVersion: 1,
    rowHashes: {
      "schedule_rule:pack clean": scheduleRuleContentHash(clean),
      "schedule_rule:pack edited": `${scheduleRuleContentHash(edited)}-edited`,
    },
  });

  const bundle = await withTenantContext(TENANT, (tx) =>
    collectUserDataBundle(tx, {
      tenantId: TENANT,
      userId: TARGET,
      rowLimit: 100,
      includeAudit: false,
    }),
  );
  exported = (bundle.data["scheduleRules"] ?? []) as typeof exported;

  await withTenantContext(TENANT, (tx) =>
    eraseUserFromTenant(tx, TENANT, TARGET),
  );
});

afterAll(cleanup);

describe("per-user erasure and schedule rule assignees (#1713)", () => {
  it("leaves the erased user's id in no rule of the tenant, deleted ones included", async () => {
    for (const name of ["pack clean", "pack edited", "hand made", "deleted"]) {
      expect(assigneeOf(await ruleByName(TENANT, name))).toBe("[REDACTED]");
    }
  });

  it("keeps the rest of the template and other people's assignments", async () => {
    expect((await ruleByName(TENANT, "hand made")).template).toEqual({
      title: "hand made",
      due_days: 3,
      remark: "r",
      assignedTo: "[REDACTED]",
    });
    expect(assigneeOf(await ruleByName(TENANT, "someone else"))).toBe(OTHER);
  });

  it("replaces the id where a template field holds it", async () => {
    const rule = await ruleByName(TENANT, "in fields");
    expect((rule.template as { fields: unknown }).fields).toEqual({
      reviewer: "[REDACTED]",
      watchers: [OTHER, "[REDACTED]"],
    });
    expect(assigneeOf(rule)).toBe(OTHER);
  });

  it("does not touch another tenant's rule with the same user id", async () => {
    expect(assigneeOf(await ruleByName(BYSTANDER, "bystander"))).toBe(TARGET);
  });

  it("keeps an unedited pack rule matching its stored hash, and an edited one not", async () => {
    const stored = await hashes(TENANT);
    expect(stored["schedule_rule:pack clean"]).toBe(
      scheduleRuleContentHash(await ruleByName(TENANT, "pack clean")),
    );
    expect(stored["schedule_rule:pack edited"]).toMatch(/-edited$/);
  });

  it("exports the rules that name the subject before erasure", () => {
    expect(exported.map((r) => r["name"]).sort()).toEqual([
      "deleted",
      "hand made",
      "in fields",
      "pack clean",
      "pack edited",
    ]);
  });
});
