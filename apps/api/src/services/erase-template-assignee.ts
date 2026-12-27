import { and, asc, eq, sql } from "drizzle-orm";
import { scheduleRules, tenantPackVersions, type DbOrTx } from "@platform/db";
import { scheduleRuleContentHash } from "@platform/scheduler";

/**
 * Takes the lock that pack apply and owner reassignment take, for every pack of the tenant. Both
 * read a version's row hashes and write the whole map back, and both lock schedule rules, so
 * erasure must hold this before its first write to schedule_rules: otherwise the two can
 * deadlock, or a refreshed hash is overwritten.
 */
export async function lockTenantPacks(
  tx: DbOrTx,
  tenantId: string,
): Promise<void> {
  const packs = await tx
    .select({ packId: tenantPackVersions.packId })
    .from(tenantPackVersions)
    .where(eq(tenantPackVersions.tenantId, tenantId))
    .orderBy(asc(tenantPackVersions.packId));
  for (const { packId } of packs) {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${tenantId}:${packId}`}, 0))`,
    );
  }
}

function replaceValue(value: unknown, from: string, to: string): unknown {
  if (value === from) return to;
  if (Array.isArray(value)) return value.map((v) => replaceValue(v, from, to));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, replaceValue(v, from, to)]),
    );
  }
  return value;
}

/**
 * Replaces the erased user's id wherever a schedule rule template holds it: the assignee, or a
 * value under `fields` (#1713). The value is replaced, not removed, because a template needs
 * exactly one of assignedTo or teamId: a rule that named the user as assignee then logs failed
 * executions until an admin picks someone else, as for an erased creator (ADR-017 Decision 5).
 * A pack rule nobody had edited keeps a matching stored hash, so the next pack upgrade does not
 * treat the redaction as the tenant's own edit. The caller holds lockTenantPacks.
 */
export async function eraseFromScheduleTemplates(
  tx: DbOrTx,
  tenantId: string,
  userId: string,
  replacement: string,
): Promise<void> {
  const versions = await tx
    .select({
      packId: tenantPackVersions.packId,
      rowHashes: tenantPackVersions.rowHashes,
    })
    .from(tenantPackVersions)
    .where(eq(tenantPackVersions.tenantId, tenantId));

  const rules = await tx
    .select()
    .from(scheduleRules)
    .where(
      and(
        eq(scheduleRules.tenantId, tenantId),
        sql`jsonb_path_exists(${scheduleRules.template}, '$.** ? (@ == $id)', jsonb_build_object('id', ${userId}::text))`,
      ),
    )
    .for("update");

  const changed = new Set<string>();
  for (const rule of rules) {
    const template = replaceValue(rule.template, userId, replacement);
    await tx
      .update(scheduleRules)
      .set({ template, updatedAt: new Date() })
      .where(
        and(
          eq(scheduleRules.tenantId, tenantId),
          eq(scheduleRules.id, rule.id),
        ),
      );

    // A deleted rule may share its name with a live one; the hash belongs to the live one.
    if (rule.deletedAt) continue;
    const key = `schedule_rule:${rule.name}`;
    const before = scheduleRuleContentHash(rule);
    for (const version of versions) {
      if (version.rowHashes[key] !== before) continue;
      version.rowHashes = {
        ...version.rowHashes,
        [key]: scheduleRuleContentHash({ ...rule, template }),
      };
      changed.add(version.packId);
    }
  }

  for (const version of versions) {
    if (!changed.has(version.packId)) continue;
    await tx
      .update(tenantPackVersions)
      .set({ rowHashes: version.rowHashes })
      .where(
        and(
          eq(tenantPackVersions.tenantId, tenantId),
          eq(tenantPackVersions.packId, version.packId),
        ),
      );
  }
}
