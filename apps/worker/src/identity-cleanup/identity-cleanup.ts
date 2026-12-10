/**
 * The identity half of a tenant purge (#1265, docs/specs/tenant-purge-identity-cleanup.md).
 *
 * A purge leaves the customer's Zitadel organisation and users. An operator deletes the organisation
 * as a separate, guarded step: it is irreversible, and on a customer-run Zitadel the organisation may
 * not be OpenWind's to delete, so nothing here runs on its own. Deleting the organisation removes the
 * rows Zitadel serves; its event history keeps the earlier profile values (F1 of the spec).
 */
import { and, desc, eq, isNotNull, isNull } from "drizzle-orm";
import {
  db,
  tenants,
  withTenantContext,
  withTenantLifecycleContext,
} from "@platform/db";
import { deleteOrg } from "@platform/auth";
import { writeAuditEntry } from "@platform/audit";
import { logger } from "@platform/logger";

export interface OutstandingIdentityCleanup {
  tenantId: string;
  name: string;
  isSandbox: boolean;
  zitadelOrgId: string;
  purgedAt: Date;
}

export type IdentityCleanupErrorCode =
  | "NOT_FOUND"
  | "NOT_PURGED"
  | "NO_ORG"
  | "ALREADY_DONE"
  | "ORG_MISMATCH"
  | "ZITADEL_REFUSED";

export class IdentityCleanupError extends Error {
  constructor(
    readonly code: IdentityCleanupErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "IdentityCleanupError";
  }
}

/** Purged tenants whose Zitadel organisation has not been deleted, newest first. */
export async function listOutstandingIdentityCleanups(): Promise<
  OutstandingIdentityCleanup[]
> {
  const rows = await db
    .select({
      tenantId: tenants.id,
      name: tenants.name,
      isSandbox: tenants.isSandbox,
      zitadelOrgId: tenants.zitadelOrgId,
      purgedAt: tenants.updatedAt,
    })
    .from(tenants)
    .where(
      and(
        eq(tenants.status, "purged"),
        isNotNull(tenants.zitadelOrgId),
        isNull(tenants.identityCleanupAt),
      ),
    )
    .orderBy(desc(tenants.updatedAt), desc(tenants.id));
  return rows.flatMap((r) =>
    r.zitadelOrgId === null ? [] : [{ ...r, zitadelOrgId: r.zitadelOrgId }],
  );
}

export interface DeleteIdentityOrgInput {
  tenantId: string;
  /** The organisation id the operator typed. It must equal the one on the purged tenant. */
  confirmOrgId: string;
  /** Who is acting, for the audit row. */
  operator: string;
}

/**
 * Deletes the purged tenant's Zitadel organisation after the guards below, then records when. The
 * guards: the tenant must be purged, still have an organisation that has not been cleaned up, and
 * the typed organisation id must equal the stored one, so a mistyped tenant id or a customer-owned
 * organisation is never deleted by accident.
 */
export async function deleteTenantIdentityOrg(
  input: DeleteIdentityOrgInput,
): Promise<{ tenantId: string; zitadelOrgId: string }> {
  const { tenantId, confirmOrgId, operator } = input;
  const [tenant] = await db
    .select({
      status: tenants.status,
      zitadelOrgId: tenants.zitadelOrgId,
      identityCleanupAt: tenants.identityCleanupAt,
    })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .limit(1);

  if (!tenant) {
    throw new IdentityCleanupError("NOT_FOUND", "No such tenant");
  }
  if (tenant.status !== "purged") {
    throw new IdentityCleanupError(
      "NOT_PURGED",
      `The tenant is "${tenant.status}", not purged. Delete its Zitadel organisation only after the purge has finished.`,
    );
  }
  if (!tenant.zitadelOrgId) {
    throw new IdentityCleanupError(
      "NO_ORG",
      "The tenant has no Zitadel organisation on record",
    );
  }
  if (tenant.identityCleanupAt) {
    throw new IdentityCleanupError(
      "ALREADY_DONE",
      `The organisation was already deleted at ${tenant.identityCleanupAt.toISOString()}`,
    );
  }
  if (tenant.zitadelOrgId !== confirmOrgId) {
    throw new IdentityCleanupError(
      "ORG_MISMATCH",
      "The organisation id given is not the one recorded for this tenant",
    );
  }

  const orgId = tenant.zitadelOrgId;
  let deleted = false;
  try {
    deleted = await deleteOrg(orgId);
  } catch (err) {
    logger.error(
      { err, tenantId, zitadelOrgId: orgId },
      "identity cleanup: deleteOrg threw",
    );
  }
  if (!deleted) {
    throw new IdentityCleanupError(
      "ZITADEL_REFUSED",
      "Zitadel did not delete the organisation (see the log); nothing was recorded",
    );
  }

  const now = new Date();
  await withTenantLifecycleContext((tx) =>
    tx
      .update(tenants)
      .set({ identityCleanupAt: now })
      .where(
        and(
          eq(tenants.id, tenantId),
          eq(tenants.status, "purged"),
          isNull(tenants.identityCleanupAt),
        ),
      ),
  );
  // 'updated' on the tenant: a new audit action would need a rewrite of admin_audit_log's CHECK
  // constraint, a large table, for one operator command. The organisation is already gone and
  // recorded by now, so a failure to write the audit row is logged loudly rather than thrown.
  await withTenantContext(tenantId, (tx) =>
    writeAuditEntry(tx, {
      tenantId,
      actorId: `operator:${operator}`,
      actorType: "system",
      resourceType: "tenant",
      resourceId: tenantId,
      action: "updated",
      afterSnapshot: { identityCleanupAt: now.toISOString() },
      metadata: { event: "identity_org_deleted", zitadelOrgId: orgId },
    }),
  ).catch((err: unknown) => {
    logger.error(
      { err, tenantId, zitadelOrgId: orgId, operator },
      "identity cleanup: the organisation was deleted and recorded, but its audit row could not be written",
    );
  });
  logger.info(
    { tenantId, zitadelOrgId: orgId, operator },
    "identity cleanup: Zitadel organisation deleted",
  );
  return { tenantId, zitadelOrgId: orgId };
}
