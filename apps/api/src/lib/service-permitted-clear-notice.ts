/**
 * Q-8 / Q-9 notice when R6 clears `servicePermitted` on a transition whose outcome becomes deciding
 * (docs/specs/transition-outcomes.md R6, Q-8, Q-9; #1749).
 *
 * Notifies the same recipients as the API key expiry worker for each active service key in the
 * tenant that holds `entity:ticket:transition`:
 * - The key's creator, if they are still an admin of the tenant.
 * - The tenant's current admins instead when the creator is no longer an admin (Q-8).
 * - The tenant's current admins when the key has no recorded creator (`created_by` is null,
 *   minted before migration 0053) so no cleared flag goes unannounced (Q-9).
 */

import { and, eq, gt, isNotNull, isNull, or } from "drizzle-orm";
import {
  withTenantContext,
  apiKeys,
  tenants,
  notifications,
  notificationRecipients,
  outboxEvents,
} from "@platform/db";
import { listUserIdsWithRole } from "@platform/auth";
import { OUTBOUND_HANDOFF_EVENT } from "@platform/automation-engine";
import { logger } from "@platform/logger";
import { getRedis, NOTIFICATION_PUSH_CHANNEL } from "@platform/redis";
import { notificationDispatchTotal } from "@platform/telemetry";

const NOTICE_TYPE = "service_permitted.cleared";
const SERVICE_TRANSITION_SCOPE = "entity:ticket:transition";
const MAX_FALLBACK_RECIPIENTS = 10;

export type ClearedTransitionSummary = {
  id: string;
  fromState: string;
  toState: string;
  label: string | null;
  outcome: string | null;
};

function plain(value: string): string {
  return value.replace(/[<>]/g, "");
}

/**
 * Resolves recipients for a service key:
 * - Q-8: creator if verified as a current admin; otherwise current admins.
 * - Q-9: `createdBy === null` falls back to current admins.
 * - Fail-closed on admin lookup failure (`admins.size === 0`): returns `[]` so a
 *   departed or demoted creator is never notified when admin membership cannot be verified.
 */
export function resolveClearedFlagRecipients(
  createdBy: string | null,
  admins: ReadonlySet<string>,
): string[] {
  if (createdBy !== null && admins.has(createdBy)) {
    return [createdBy];
  }
  return [...admins].sort().slice(0, MAX_FALLBACK_RECIPIENTS);
}

function buildNoticeBody(
  keyName: string,
  workflowName: string,
  clearedTransitions: ReadonlyArray<ClearedTransitionSummary>,
): string {
  const transitionList = clearedTransitions
    .map((t) => {
      const name = t.label
        ? `"${plain(t.label)}" (${plain(t.fromState)} -> ${plain(t.toState)})`
        : `${plain(t.fromState)} -> ${plain(t.toState)}`;
      return t.outcome ? `${name} [${plain(t.outcome)}]` : name;
    })
    .join(", ");
  return (
    `Service transition permission was cleared on workflow "${plain(workflowName)}" ` +
    `for ${transitionList} because a deciding outcome was set. ` +
    `Service key "${plain(keyName)}" can no longer trigger those transitions.`
  );
}

export async function notifyServicePermittedCleared(params: {
  tenantId: string;
  workflowId: string;
  workflowName: string;
  clearedTransitions: ReadonlyArray<ClearedTransitionSummary>;
}): Promise<{ notifiedKeys: number; notificationsSent: number }> {
  const { tenantId, workflowId, workflowName, clearedTransitions } = params;
  if (clearedTransitions.length === 0) {
    return { notifiedKeys: 0, notificationsSent: 0 };
  }

  const now = new Date();
  const { keys, orgId } = await withTenantContext(tenantId, async (tx) => {
    const activeServiceKeys = await tx
      .select({
        id: apiKeys.id,
        name: apiKeys.name,
        createdBy: apiKeys.createdBy,
        scopes: apiKeys.scopes,
      })
      .from(apiKeys)
      .where(
        and(
          eq(apiKeys.tenantId, tenantId),
          isNull(apiKeys.revokedAt),
          isNotNull(apiKeys.serviceId),
          or(isNull(apiKeys.expiresAt), gt(apiKeys.expiresAt, now)),
        ),
      );
    const matching = activeServiceKeys.filter((k) =>
      k.scopes.includes(SERVICE_TRANSITION_SCOPE),
    );
    if (matching.length === 0) {
      return { keys: [], orgId: null };
    }
    const [tenantRow] = await tx
      .select({ zitadelOrgId: tenants.zitadelOrgId })
      .from(tenants)
      .where(eq(tenants.id, tenantId))
      .limit(1);
    return { keys: matching, orgId: tenantRow?.zitadelOrgId ?? null };
  });

  if (keys.length === 0) {
    return { notifiedKeys: 0, notificationsSent: 0 };
  }

  // Resolve current admins once outside any DB transaction so network calls never hold DB locks.
  // Retry once on transient IdP failure; fail closed if still unavailable so an unverified/departed
  // creator never receives sensitive workflow/key details, and record the drop in metrics + error logs.
  let admins = new Set<string>();
  let adminLookupFailed = false;
  if (orgId) {
    try {
      admins = await listUserIdsWithRole(orgId, "admin");
    } catch (firstErr) {
      try {
        admins = await listUserIdsWithRole(orgId, "admin");
      } catch (err) {
        adminLookupFailed = true;
        notificationDispatchTotal.add(1, {
          channel: "in_app",
          outcome: "dropped_admin_lookup_failed",
        });
        logger.error(
          { err, firstErr, tenantId, workflowId },
          "service-permitted-clear-notice: could not list tenant admins after retry; notice dropped (fail-closed)",
        );
      }
    }
  }

  const title = "Service transition permission cleared";
  const link = `/workflows/${workflowId}`;
  let notifiedKeys = 0;
  let notificationsSent = 0;

  for (const key of keys) {
    const recipients = resolveClearedFlagRecipients(key.createdBy, admins);
    if (recipients.length === 0) {
      if (!adminLookupFailed) {
        notificationDispatchTotal.add(1, {
          channel: "in_app",
          outcome: "dropped_no_recipients",
        });
        logger.warn(
          { tenantId, workflowId, keyRowId: key.id },
          "service-permitted-clear-notice: no recipients resolved for key",
        );
      }
      continue;
    }

    const body = buildNoticeBody(key.name, workflowName, clearedTransitions);
    const created = await withTenantContext(tenantId, async (tx) => {
      const [notification] = await tx
        .insert(notifications)
        .values({ tenantId, type: NOTICE_TYPE, title, body, link })
        .returning({
          id: notifications.id,
          createdAt: notifications.createdAt,
        });
      if (!notification) {
        throw new Error("notifications insert returned no row");
      }
      await tx.insert(notificationRecipients).values(
        recipients.map((userId) => ({
          notificationId: notification.id,
          tenantId,
          userId,
        })),
      );
      await tx.insert(outboxEvents).values({
        tenantId,
        eventType: OUTBOUND_HANDOFF_EVENT,
        version: 1,
        payload: {
          notificationId: notification.id,
          tenantId,
        },
      });
      return notification;
    });

    for (const userId of recipients) {
      await getRedis()
        .publish(
          NOTIFICATION_PUSH_CHANNEL,
          JSON.stringify({
            tenantId,
            userId,
            notification: {
              id: created.id,
              type: NOTICE_TYPE,
              title,
              body,
              link,
              createdAt: created.createdAt.toISOString(),
            },
          }),
        )
        .catch((err: unknown) => {
          logger.warn(
            { err, tenantId, notificationId: created.id },
            "service-permitted-clear-notice: failed to publish live push",
          );
        });
    }

    notifiedKeys++;
    notificationsSent += recipients.length;
    logger.info(
      {
        tenantId,
        workflowId,
        keyRowId: key.id,
        recipients: recipients.length,
        clearedCount: clearedTransitions.length,
      },
      "service-permitted-clear-notice: notice sent",
    );
  }

  return { notifiedKeys, notificationsSent };
}
