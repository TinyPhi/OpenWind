import {
  listOrgUsers,
  lookupOrgIdByTenantId,
  readUserRoles,
} from "@platform/auth";

/**
 * Who in this organisation may still get WhatsApp alerts and summaries:
 * active human users of the tenant's Zitadel org who hold at least one
 * project role (owner decision 2026-12-10). A user removed from the org
 * (deleted, deactivated, locked or all roles taken away) gets nothing; their
 * stored consent stays, so alerts start again once they are added back.
 *
 * Both Zitadel lists are cached for a few minutes (@platform/auth), so a
 * removal takes effect within that time.
 *
 * Returns null when membership cannot be known right now: no org mapped to
 * the tenant, Zitadel answered with no users or no role grants (an outage or a
 * missing service account; a real org always has at least its admin), or the
 * list of role grants may miss someone.
 * Callers must not send then; they retry later instead of dropping.
 */
export async function getWhatsAppMemberIds(
  tenantId: string,
): Promise<ReadonlySet<string> | null> {
  const orgId = await lookupOrgIdByTenantId(tenantId);
  if (!orgId) return null;

  const [users, { rolesByUserId, complete }] = await Promise.all([
    listOrgUsers(orgId),
    readUserRoles(orgId),
  ]);
  if (users.length === 0 || !complete || rolesByUserId.size === 0) return null;

  const members = new Set<string>();
  for (const user of users) {
    const roles = rolesByUserId.get(user.userId) ?? [];
    if (roles.length > 0) members.add(user.userId);
  }
  return members;
}

/** Thrown when membership is unknown, so the job is retried, not dropped. */
export class WhatsAppMembershipUnknownError extends Error {
  constructor() {
    super("WhatsApp: org membership could not be read from Zitadel");
    this.name = "WhatsAppMembershipUnknownError";
  }
}
