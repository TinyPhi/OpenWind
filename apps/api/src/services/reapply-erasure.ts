import { and, eq, notInArray, sql } from "drizzle-orm";
import { auditResourceId, writeAuditEntry } from "@platform/audit";
import {
  adminAuditLog,
  db,
  tenants,
  tenantUsers,
  withTenantContext,
} from "@platform/db";
import { logger } from "@platform/logger";
import { optOutWhatsAppNumber } from "../lib/whatsapp-opt-out.js";
import { eraseUserFromTenant } from "./user-erasure.js";

export type ReapplyReport = {
  tenantId: string;
  /** People erased before, whose erasure ran again (or would, on a dry run). */
  reapplied: string[];
  /** Erased once, but a member again: left alone, an admin decides. */
  skippedMembers: string[];
  /** The erasure threw for these; nothing of theirs changed. */
  failed: string[];
};

/**
 * Runs the current per-user erasure again for people erased earlier, so that references a later
 * release learned to remove are removed for them too (#1715). Who was erased comes from the
 * erasure's own audit entry. Every erasure step matches on the user id, so a second run changes
 * only what is still there. Someone who is a member again (their sign-in removal failed and they
 * came back) is skipped, because erasing would remove what they have done since.
 */
export async function reapplyPastErasures(opts: {
  apply: boolean;
  tenantId?: string;
}): Promise<ReapplyReport[]> {
  const rows = await db
    .select({ id: tenants.id })
    .from(tenants)
    .where(
      and(
        // A purged organisation keeps audit entries with the ids already redacted.
        notInArray(tenants.status, ["deleted", "purged"]),
        opts.tenantId ? eq(tenants.id, opts.tenantId) : undefined,
      ),
    )
    .orderBy(tenants.id);

  const reports: ReapplyReport[] = [];
  for (const { id: tenantId } of rows) {
    const report = await reapplyForTenant(tenantId, opts.apply);
    const { reapplied, skippedMembers, failed } = report;
    if (reapplied.length + skippedMembers.length + failed.length > 0) {
      reports.push(report);
    }
  }
  return reports;
}

async function reapplyForTenant(
  tenantId: string,
  apply: boolean,
): Promise<ReapplyReport> {
  const erased = await withTenantContext(tenantId, (tx) =>
    tx
      .selectDistinct({
        userId: sql<string>`${adminAuditLog.metadata} ->> 'userId'`,
      })
      .from(adminAuditLog)
      .where(
        and(
          eq(adminAuditLog.tenantId, tenantId),
          eq(adminAuditLog.resourceType, "user"),
          eq(adminAuditLog.action, "deleted"),
          // Only the erasure route writes a deleted user; early entries hold userId alone.
          sql`${adminAuditLog.metadata} ->> 'userId' IS NOT NULL`,
          sql`${adminAuditLog.metadata} ->> 'userId' <> '[REDACTED]'`,
        ),
      ),
  );

  const report: ReapplyReport = {
    tenantId,
    reapplied: [],
    skippedMembers: [],
    failed: [],
  };
  for (const { userId } of erased) {
    try {
      await reapplyForUser(report, userId, apply);
    } catch (err) {
      logger.error({ err, tenantId, userId }, "Re-applying erasure failed");
      report.failed.push(userId);
    }
  }
  logger.info(
    {
      tenantId,
      apply,
      reapplied: report.reapplied.length,
      skippedMembers: report.skippedMembers.length,
      failed: report.failed.length,
    },
    "Past user erasures re-applied",
  );
  return report;
}

async function reapplyForUser(
  report: ReapplyReport,
  userId: string,
  apply: boolean,
): Promise<void> {
  const { tenantId } = report;
  const whatsappPhone = await withTenantContext(
    tenantId,
    async (tx): Promise<string | null> => {
      const [member] = await tx
        .select({ userId: tenantUsers.userId })
        .from(tenantUsers)
        .where(
          and(
            eq(tenantUsers.tenantId, tenantId),
            eq(tenantUsers.userId, userId),
          ),
        )
        .limit(1);
      if (member) {
        report.skippedMembers.push(userId);
        return null;
      }
      if (!apply) return null;

      const result = await eraseUserFromTenant(tx, tenantId, userId);
      await writeAuditEntry(tx, {
        tenantId,
        actorId: "system",
        actorType: "system",
        resourceType: "user",
        resourceId: auditResourceId(userId),
        action: "updated",
        // No user id in the metadata: each run would keep it for another 90 days (#1723).
        // resourceId identifies the person (hashed, unless the id is a UUID).
        metadata: {
          reason: "erasure_reapplied",
          rotatedApiKeyIds: result.rotatedApiKeys.map((k) => k.id),
        },
      });
      return result.whatsappPhone;
    },
  );
  // Counted only once the transaction has committed.
  if (!report.skippedMembers.includes(userId)) report.reapplied.push(userId);
  // As the erase route does, after the commit (ADR-025 Decision 5).
  if (whatsappPhone !== null) {
    await optOutWhatsAppNumber(tenantId, whatsappPhone, {
      userId,
      reason: "erased",
    });
  }
}
