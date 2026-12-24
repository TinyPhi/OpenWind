import { randomBytes } from "node:crypto";
import {
  requireAuth,
  requireRole,
  requireIntrospection,
  hashApiKey,
  hashApiKeyArgon2,
  API_KEY_DEFAULT_TTL_DAYS,
  API_KEY_SERVICE_TTL_DAYS,
  API_KEY_PARTNER_TTL_DAYS,
} from "@platform/auth";
import { withTenantContext, apiKeys, registeredServices } from "@platform/db";
import { writeAuditEntry } from "@platform/audit";
import { and, eq, gt, isNull, or } from "drizzle-orm";
import { zValidator } from "../../lib/validator.js";
import { factory } from "./factory.js";
import { ApiKeyIdParamSchema } from "./id-param.js";
import { scopeCeilingError } from "./scope-ceiling.js";

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const THREE_MONTHS_MS = API_KEY_PARTNER_TTL_DAYS * MS_PER_DAY;
const TWELVE_MONTHS_MS = API_KEY_SERVICE_TTL_DAYS * MS_PER_DAY;

// ADR-012 Phase A spec R5: a distinct action from Rotate, not a variant of
// it — Rotate's whole point is a 24h dual-valid grace window (rotate.ts);
// Emergency Rotate's whole point is the opposite, an instant zero-grace kill
// for a suspected-compromised key. Kept as a fully separate code path (no
// shared branch with rotate.ts) so a future change to one can never silently
// leak a grace period into the other.
export const emergencyRotateApiKeyHandler = factory.createHandlers(
  requireAuth(),
  requireRole("admin"),
  requireIntrospection(),
  zValidator("param", ApiKeyIdParamSchema),
  async (c) => {
    const { id } = c.req.valid("param");
    const { tenantId, roles, userId } = c.get("auth");

    // M-2 (#1473): API keys must never rotate API keys — a role-format admin
    // key would otherwise be able to persist/reissue partner or service keys
    // without a signed-in human.
    if (userId.startsWith("apikey:")) {
      return c.json(
        {
          error: "FORBIDDEN",
          message:
            "API keys cannot mint or rotate API keys; a signed-in person is required.",
        },
        403,
      );
    }

    const result = await withTenantContext(tenantId, async (tx) => {
      // Same eligibility shape as Rotate — a dying (mid-grace, not yet
      // expired) key is a valid Emergency Rotate target too, since the whole
      // point is to let an admin escalate an ordinary rotation into an
      // instant kill if the predecessor turns out to be compromised during
      // its own grace window.
      const [target] = await tx
        .select({
          id: apiKeys.id,
          name: apiKeys.name,
          scopes: apiKeys.scopes,
          scopesFormat: apiKeys.scopesFormat,
          applicationName: apiKeys.applicationName,
          applicationDescription: apiKeys.applicationDescription,
          applicationContactEmail: apiKeys.applicationContactEmail,
          oidcClientId: apiKeys.oidcClientId,
          keyKind: apiKeys.keyKind,
          serviceId: apiKeys.serviceId,
        })
        .from(apiKeys)
        .where(
          and(
            eq(apiKeys.id, id),
            eq(apiKeys.tenantId, tenantId),
            isNull(apiKeys.revokedAt),
            or(isNull(apiKeys.expiresAt), gt(apiKeys.expiresAt, new Date())),
          ),
        )
        .limit(1);

      if (!target) return { error: "not_found" as const };

      if (target.keyKind === "service") {
        // #1508 / #1484 D9: refuse emergency-rotating a service key with
        // transition scope until contract T20 adds servicePermitted.
        if (target.scopes.includes("entity:ticket:transition")) {
          return { error: "transition_verb_unavailable" as const };
        }
        if (!target.serviceId) {
          return { error: "service_not_found" as const };
        }
        const [svc] = await tx
          .select({
            id: registeredServices.id,
            status: registeredServices.status,
          })
          .from(registeredServices)
          .where(
            and(
              eq(registeredServices.id, target.serviceId),
              eq(registeredServices.tenantId, tenantId),
            ),
          )
          .limit(1);
        if (!svc) {
          return { error: "service_not_found" as const };
        }
        if (svc.status !== "active") {
          return { error: "service_disabled" as const };
        }
      }

      // Same re-check as Rotate, same reasoning (#223) — only meaningful for
      // role-format keys; action-format keys are never gated by the
      // creator's own role ceiling (ADR-012 Decision #3).
      if (target.scopesFormat === "role") {
        const scopeError = scopeCeilingError(roles, target.scopes);
        if (scopeError) return { error: "forbidden" as const, scopeError };
      }

      // Spec R5: "if the emergency-rotated key has a live successor (i.e. it
      // was mid-grace as a Rotate predecessor), that successor is also
      // killed instantly and a genuinely new key is issued in place of
      // both." A live successor is any row whose rotatedFrom points at the
      // target and that hasn't itself already been revoked/expired.
      const [liveSuccessor] = await tx
        .select({ id: apiKeys.id })
        .from(apiKeys)
        .where(
          and(
            eq(apiKeys.tenantId, tenantId),
            eq(apiKeys.rotatedFrom, target.id),
            isNull(apiKeys.revokedAt),
            or(isNull(apiKeys.expiresAt), gt(apiKeys.expiresAt, new Date())),
          ),
        )
        .limit(1);

      // Generated only once eligibility + scope checks pass — same
      // slow-hash-avoidance reasoning as rotate.ts (review finding, PR #361).
      const rawKey = `sk_live_${randomBytes(32).toString("base64url")}`;
      const keyHash = hashApiKey(rawKey);
      const keyHashArgon2 = await hashApiKeyArgon2(rawKey);
      const isServiceKey = target.keyKind === "service";
      const expiresAt = isServiceKey
        ? new Date(Date.now() + TWELVE_MONTHS_MS)
        : target.scopesFormat === "action"
          ? new Date(Date.now() + THREE_MONTHS_MS)
          : new Date(
              Date.now() + API_KEY_DEFAULT_TTL_DAYS * 24 * 60 * 60 * 1000,
            );

      // Zero grace, unlike rotate.ts's shortened-but-nonzero overlap window
      // — revoked_at is set immediately, the defining difference of this
      // endpoint. Run BEFORE the insert below, not after (review finding,
      // PrabhuVijit on PR #446) — the new row carries the target's own
      // oidcClientId forward for action-format keys, and Postgres checks
      // unique constraints immediately (not deferred), so if the insert ran
      // first, both rows would briefly hold oidc_client_id_active = true
      // at once and the insert itself would fail the very index this instant
      // kill exists to satisfy — the exact ordering rotate.ts's own handoff
      // comment already documents.
      await tx
        .update(apiKeys)
        .set({ revokedAt: new Date(), revokedBy: userId })
        .where(and(eq(apiKeys.id, target.id), eq(apiKeys.tenantId, tenantId)));

      if (liveSuccessor) {
        await tx
          .update(apiKeys)
          .set({ revokedAt: new Date(), revokedBy: userId })
          .where(
            and(
              eq(apiKeys.id, liveSuccessor.id),
              eq(apiKeys.tenantId, tenantId),
            ),
          );
      }
      const [created] = await tx
        .insert(apiKeys)
        .values({
          tenantId,
          name: target.name,
          scopes: target.scopes,
          scopesFormat: target.scopesFormat,
          keyHash,
          keyHashArgon2,
          createdBy: userId,
          expiresAt,
          rotatedFrom: target.id,
          ...(isServiceKey
            ? {
                keyKind: "service" as const,
                serviceId: target.serviceId,
              }
            : target.scopesFormat === "action"
              ? {
                  applicationName: target.applicationName,
                  applicationDescription: target.applicationDescription,
                  applicationContactEmail: target.applicationContactEmail,
                  oidcClientId: target.oidcClientId,
                }
              : {}),
        })
        .returning({
          id: apiKeys.id,
          name: apiKeys.name,
          scopes: apiKeys.scopes,
          scopesFormat: apiKeys.scopesFormat,
          createdAt: apiKeys.createdAt,
          expiresAt: apiKeys.expiresAt,
          applicationName: apiKeys.applicationName,
          oidcClientId: apiKeys.oidcClientId,
          keyKind: apiKeys.keyKind,
          serviceId: apiKeys.serviceId,
        });
      if (!created) {
        throw new Error("api_keys insert returned no row");
      }

      await writeAuditEntry(tx, {
        tenantId,
        actorId: userId,
        actorType: "user",
        resourceId: target.id,
        resourceType: "api_key",
        action: "deleted",
        beforeSnapshot: { name: target.name, scopes: target.scopes },
        metadata: {
          emergencyRotate: true,
          replacedBy: created.id,
          liveSuccessorAlsoKilled: liveSuccessor?.id ?? null,
        },
      });
      await writeAuditEntry(tx, {
        tenantId,
        actorId: userId,
        actorType: "user",
        resourceId: created.id,
        resourceType: "api_key",
        action: "created",
        afterSnapshot: {
          name: created.name,
          scopes: created.scopes,
          scopesFormat: created.scopesFormat,
          expiresAt: created.expiresAt,
        },
        metadata: { emergencyRotatedFrom: target.id },
      });

      return { created, rawKey };
    });

    if ("error" in result) {
      if (result.error === "forbidden") {
        return c.json({ error: "FORBIDDEN", message: result.scopeError }, 403);
      }
      if (result.error === "service_disabled") {
        return c.json(
          {
            error: "SERVICE_DISABLED",
            message: "Cannot rotate a key for a disabled service",
          },
          422,
        );
      }
      if (result.error === "transition_verb_unavailable") {
        return c.json(
          {
            error: "SERVICE_VERB_NOT_YET_AVAILABLE",
            message:
              "entity:ticket:transition is not yet available on service keys until workflow transitions support servicePermitted.",
          },
          422,
        );
      }
      if (result.error === "service_not_found") {
        return c.json(
          {
            error: "NOT_FOUND",
            message: "Registered service not found for this tenant",
          },
          404,
        );
      }
      return c.json({ error: "NOT_FOUND", message: "API key not found" }, 404);
    }

    return c.json(
      {
        data: {
          ...result.created,
          // Raw key is only returned here — it cannot be recovered later
          key: result.rawKey,
        },
      },
      201,
    );
  },
);
