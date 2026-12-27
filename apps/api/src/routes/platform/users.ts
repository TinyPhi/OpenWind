import { Hono } from "hono";
import { requireAuth, requireRole } from "@platform/auth";
import {
  db,
  tenantUsers,
  withTenantContext,
  openSupersetErasureRequest,
} from "@platform/db";
import {
  supersetErasureOpenedUnverified,
  supersetErasureOwed,
} from "@platform/redis";
import { eq } from "drizzle-orm";
import {
  listOrgUsers,
  listUserRolesByUserId,
  invalidateUserCache,
  deleteUser,
} from "../../lib/zitadel-management.js";
import type { AuthContext } from "@platform/auth";
import { writeAuditEntry, auditResourceId } from "@platform/audit";
import { logger } from "@platform/logger";
import { eraseUserFromTenant } from "../../services/user-erasure.js";
import { enqueueSupersetCacheFlush } from "../../lib/superset-cache-flush-queue.js";
import {
  eraseUserInSuperset,
  resolveSupersetErasureState,
} from "../../lib/superset-erasure-queue.js";
import { resolveTenantMembers } from "../../lib/ensure-user-refs.js";
import { enforceErasureRateLimit } from "../../lib/rate-limit-tiers.js";
import { userExportRouter } from "./user-export.js";
import {
  hidesMemberDetails,
  safeMemberName,
} from "../../lib/member-details.js";
import { optOutWhatsAppNumber } from "../../lib/whatsapp-opt-out.js";

type AppVars = { Variables: { auth: AuthContext } };

export const usersRouter = new Hono<AppVars>();

export interface MergedOrgUser {
  userId: string;
  email: string;
  displayName: string;
  loginName: string;
  roles: string[];
}

/**
 * Shared Zitadel-org-users + tenant_users merge, parameterized by which
 * roles to include. Extracted so /users ("user" employees) and /admin/members
 * (admins, agents and "user" employees, for on-call assignment -- PR #602
 * review) apply the same
 * merge/dedup/sort logic with a different role filter, rather than each
 * re-implementing it.
 */
export async function listMergedOrgUsersByRole(
  tenantId: string,
  orgId: string | undefined,
  allowedRoles: readonly string[],
  bust: boolean,
): Promise<MergedOrgUser[]> {
  if (bust) invalidateUserCache();

  const hasAllowedRole = (roles: string[]): boolean =>
    roles.some((r) => allowedRoles.includes(r));

  const [zitadelUsers, rolesByUserId, dbRows] = await Promise.all([
    orgId ? listOrgUsers(orgId) : Promise.resolve([]),
    orgId
      ? listUserRolesByUserId(orgId)
      : Promise.resolve(new Map<string, string[]>()),
    withTenantContext(tenantId, (tx) =>
      tx
        .select({
          userId: tenantUsers.userId,
          email: tenantUsers.email,
          displayName: tenantUsers.displayName,
        })
        .from(tenantUsers)
        .where(eq(tenantUsers.tenantId, tenantId)),
    ),
  ]);

  // Build a lookup of DB-enriched display names (set on login)
  const dbByUserId = new Map(dbRows.map((r) => [r.userId, r]));

  // Merge: Zitadel is source of truth for names; DB only enriches when it has
  // a *real* display name (not the userId placeholder stored when JWT has no claims).
  const zitadelByUserId = new Map(zitadelUsers.map((u) => [u.userId, u]));
  const merged: MergedOrgUser[] = zitadelUsers
    .filter((u) => hasAllowedRole(rolesByUserId.get(u.userId) ?? []))
    .map((u) => {
      const dbRow = dbByUserId.get(u.userId);
      // DB display name is only useful when it differs from the userId (i.e. a real name was stored)
      const dbDisplayName =
        dbRow?.displayName && dbRow.displayName !== u.userId
          ? dbRow.displayName
          : null;
      return {
        userId: u.userId,
        email: dbRow?.email ?? u.email,
        displayName: dbDisplayName ?? u.displayName,
        loginName: u.loginName,
        roles: rolesByUserId.get(u.userId) ?? [],
      };
    });

  // Also include DB users not returned by Zitadel (e.g. instance admin in default org).
  // Skip ghost entries: service accounts or stale rows with no email and no real display name.
  for (const r of dbRows) {
    const roles = rolesByUserId.get(r.userId) ?? [];
    if (!zitadelByUserId.has(r.userId) && hasAllowedRole(roles)) {
      const realName =
        r.displayName && r.displayName !== r.userId ? r.displayName : null;
      // If there's neither a real name nor an email this is a service account / stale entry — skip it
      if (!realName && !r.email) continue;
      merged.push({
        userId: r.userId,
        email: r.email ?? "",
        displayName: realName ?? r.email ?? r.userId,
        loginName: r.email ?? r.userId,
        roles,
      });
    }
  }

  merged.sort((a, b) => a.displayName.localeCompare(b.displayName));
  return merged;
}

// GET /users — returns org users holding the "user" role (employees without admin
// rights), alphabetically by display name. Feeds the users page, the @mention picker
// and the assignee pickers, so the role filter lives here once for every consumer.
// Merges Zitadel org users (source of truth) with tenant_users DB records
// (which hold locally-resolved display names for users who have logged in).
usersRouter.get(
  "/",
  requireAuth(db),
  requireRole("admin", "agent", "user"),
  async (c) => {
    const auth = c.get("auth");
    const { tenantId, orgId } = auth;
    const merged = await listMergedOrgUsersByRole(
      tenantId,
      orgId,
      ["user"],
      c.req.query("bust") === "1",
    );
    // The mention and assignee pickers need the names, so they stay when details are hidden.
    if (await hidesMemberDetails(auth)) {
      return c.json({
        data: merged.map((u) => ({
          userId: u.userId,
          displayName: safeMemberName(u.displayName, u.userId),
          email: "",
          loginName: "",
          roles: [],
        })),
      });
    }
    return c.json({ data: merged });
  },
);

// POST /users/:userId/export and its download — GDPR Art. 15/20 export, admin-only
// (handlers in user-export.ts, beside the erasure route below).
usersRouter.route("/", userExportRouter);

// DELETE /users/:userId — GDPR per-user erasure endpoint, admin-only
usersRouter.delete(
  "/:userId",
  requireAuth(db),
  requireRole("admin"),
  async (c) => {
    const { tenantId, orgId, userId: adminUserId } = c.get("auth");
    const targetUserId = c.req.param("userId");

    // An admin cannot erase themselves: it would remove their own sign-in mid-request, and an
    // organisation could lose its last admin. The Users page hides this option; this enforces it.
    if (targetUserId === adminUserId) {
      return c.json(
        {
          error: "CANNOT_ERASE_SELF",
          message: "You cannot erase your own account.",
        },
        403,
      );
    }

    const { allowed, resetAt } = await enforceErasureRateLimit(
      tenantId,
      adminUserId,
    );
    if (!allowed) {
      c.header(
        "Retry-After",
        String(Math.max(1, resetAt - Math.ceil(Date.now() / 1000))),
      );
      return c.json(
        { error: "RATE_LIMITED", message: "Too many erase requests" },
        429,
      );
    }

    // An admin erases only people of their own organisation. The Zitadel delete below is
    // instance-wide, so without this an id from another organisation would lose its sign-in. A
    // member who has never signed in counts (found in this org's Zitadel users). Another
    // organisation's id gets the same answer as one that does not exist.
    const members = await resolveTenantMembers(tenantId, [targetUserId], orgId);
    if (!members.has(targetUserId)) {
      return c.json(
        {
          error: "NOT_FOUND",
          message: "No user with this id in this organisation",
        },
        404,
      );
    }

    // Decided before the transaction so the request below commits with the erasure (#1212).
    const supersetState = await resolveSupersetErasureState();
    const supersetOwed = supersetErasureOwed(supersetState);
    const supersetUnverified = supersetErasureOpenedUnverified(supersetState);

    let wasMember = false;
    let reportingAuditRowsPseudonymised = 0;
    // The transaction answers with the WhatsApp number it removed (ADR-025 Decision 5).
    const whatsappPhone = await withTenantContext(tenantId, async (tx) => {
      const erased = await eraseUserFromTenant(tx, tenantId, targetUserId);
      const {
        rotatedApiKeys,
        redactedServiceContacts,
        redactedPartnerContacts,
      } = erased;
      wasMember = erased.wasMember;
      reportingAuditRowsPseudonymised = erased.reportingAuditRowsPseudonymised;
      // #688: one entry per key put on a forced rotation window, so admins
      // can find every key the erased user created and rotate it in time.
      for (const key of rotatedApiKeys) {
        await writeAuditEntry(tx, {
          tenantId,
          actorId: adminUserId,
          actorType: "user",
          resourceType: "api_key",
          resourceId: key.id,
          action: "updated",
          metadata: {
            reason: "creator_erased",
            rotateBy: key.expiresAt?.toISOString() ?? null,
          },
        });
      }
      // G-1 (#1473): the service's contact was the erased person's own
      // address; the entry tells admins to set a role mailbox instead.
      for (const service of redactedServiceContacts) {
        await writeAuditEntry(tx, {
          tenantId,
          actorId: adminUserId,
          actorType: "user",
          resourceType: "registered_service",
          resourceId: service.id,
          action: "updated",
          metadata: { reason: "contact_email_erased" },
        });
      }
      // #1561: the same for a partner key's application contact.
      for (const key of redactedPartnerContacts) {
        await writeAuditEntry(tx, {
          tenantId,
          actorId: adminUserId,
          actorType: "user",
          resourceType: "api_key",
          resourceId: key.id,
          action: "updated",
          metadata: { reason: "contact_email_erased" },
        });
      }

      // 10. Audit log entry for erasure
      // NOTE ON adminAuditLog (GDPR Finding 8):
      // The adminAuditLog table is not anonymized or deleted here because:
      // (a) It has a database-level INSERT+SELECT only permission structure for security hardening,
      //     making updates to historical audit logs impossible for the application database role.
      // (b) It is exempt from GDPR Article 17 erasure requests under Article 17(3)(b)
      //     (for compliance with a legal obligation or execution of public interest tasks,
      //     specifically maintaining an unalterable security audit trail of administrative actions).
      await writeAuditEntry(tx, {
        tenantId,
        actorId: adminUserId,
        actorType: "user",
        resourceType: "user",
        // resource_id is a uuid column and a Zitadel user id is not one, so a raw id made this
        // insert throw and rolled the whole erasure back.
        resourceId: auditResourceId(targetUserId),
        action: "deleted",
        metadata: {
          userId: targetUserId,
          wasMember,
          reportingAuditRowsPseudonymised,
        },
      });

      // #1212: what Superset still owes is recorded with the erasure itself, so a crash between
      // this commit and the enqueue below cannot leave an erasure that nothing tracks. Only for a
      // member, and only when Superset could hold their data.
      if (wasMember && supersetOwed) {
        await openSupersetErasureRequest(tx, {
          tenantId,
          target: {
            kind: "user",
            subject: targetUserId,
            subjectHash: auditResourceId(targetUserId),
          },
          requestedAt: new Date(),
          openedUnverified: supersetUnverified,
        });
      }
      return erased.whatsappPhone;
    });

    // ADR-025 Decision 5: the WhatsApp number is gone from the tenant config; opt it out at the
    // organisation's NMS project too. Best effort, logged by masked number only, never thrown.
    if (whatsappPhone !== null) {
      await optOutWhatsAppNumber(tenantId, whatsappPhone, {
        userId: targetUserId,
        reason: "erased",
      });
    }

    // Zitadel account erasure (Finding 7 & Finding 9). The data above is already erased; if the
    // sign-in cannot be removed the reply says so instead of success, because the person could
    // still sign in. Repeating the request is safe: they are still one of the organisation's
    // Zitadel users, the data erase finds nothing left, and the delete is tried again.
    const signInRemoved = await deleteUser(targetUserId).catch(
      (err: unknown) => {
        logger.error(
          { err, targetUserId },
          "GDPR erasure: failed to delete user account from Zitadel",
        );
        return false;
      },
    );
    if (!signInRemoved) {
      logger.error(
        { tenantId, targetUserId },
        "GDPR erasure: data erased but the Zitadel sign-in was not removed",
      );
    }

    invalidateUserCache();

    // #728: Superset's cached query results can hold this user's data and are not keyed by user,
    // so they are flushed once the erasure has committed. Never throws.
    await enqueueSupersetCacheFlush(tenantId, "user_erased");

    // #728: with Superset Stage 2 on, their Superset account, queries and logs are erased by a
    // worker job that retries until it finishes and records the outcome. Never throws. Only for a
    // member of this tenant: Superset also matches an account of the subject that holds no tenant
    // role, and an admin must not reach a person outside their organisation through it. The reply
    // says what happened, so the admin can be told (a toast once the admin-ui has an erase button).
    const superset = await eraseUserInSuperset({
      tenantId,
      subject: targetUserId,
      wasMember,
      state: supersetState,
    });

    if (!signInRemoved) {
      return c.json(
        {
          success: false,
          error: "SIGN_IN_NOT_REMOVED",
          message:
            "The user's data was erased, but their sign-in could not be removed. Try again.",
          superset,
        },
        502,
      );
    }
    return c.json({ success: true, superset });
  },
);
