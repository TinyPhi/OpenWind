import { randomBytes } from "node:crypto";
import { zValidator } from "../../lib/validator.js";
import { z } from "zod";
import { env } from "@platform/config";
import {
  requireAuth,
  requireRole,
  requireIntrospection,
  hashApiKey,
  hashApiKeyArgon2,
  API_KEY_DEFAULT_TTL_DAYS,
  API_KEY_SERVICE_TTL_DAYS,
  API_KEY_PARTNER_TTL_DAYS,
  detectScopesFormat,
  unknownTicketActionScopes,
  assertExternalIssuerEgressAllowed,
} from "@platform/auth";
import {
  db,
  withTenantContext,
  apiKeys,
  registeredServices,
  entityInstances,
  isUniqueViolation,
  isCheckViolation,
} from "@platform/db";
import { writeAuditEntry } from "@platform/audit";
import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { factory } from "./factory.js";
import { scopeCeilingError } from "./scope-ceiling.js";

// ADR-012 Phase A: the third-party application record is only required when
// the submitted scopes are action-format (i.e. this is a third-party key) —
// the pre-existing internal/role-format key creation flow is unchanged and
// does not need to supply any of these fields.
const CreateApiKeySchema = z.object({
  name: z.string().min(1).max(200),
  scopes: z.array(z.string().min(1)).default([]),
  // .trim() before .min()/.max(), same fix and same reason as
  // externalIssuer/externalOrgId below -- a direct API caller bypassing the
  // admin UI's own trim could otherwise store a value with stray leading/
  // trailing whitespace, even though the uniqueness check and DB index both
  // normalize it away for comparison purposes.
  applicationName: z.string().trim().min(1).max(200).optional(),
  applicationDescription: z.string().max(2000).optional(),
  // 320 = RFC 5321's max total address length; matches migration 0069's
  // CHECK constraint (issue #445) so an oversized value 400s here, not at
  // the DB.
  applicationContactEmail: z.string().email().max(320).optional(),
  oidcClientId: z.string().min(1).max(200).optional(),
  // docs/specs/third-party-key-external-org-mapping.md — only needed when
  // this key's acting-person tokens come from a different IdP than the
  // platform's configured primary. externalIssuer is always explicit admin
  // input (spec §I's resolved decision) — never derived via a live
  // discovery-document fetch during this request.
  // PR #546 review (PrabhuVijit) -- .trim() must run before .url()/.min(1)
  // (code-style.md's Zod-ordering invariant), not after: with .trim() last,
  // a caller could POST " " (length 1, passes .min(1)), which is then
  // trimmed to "" and stored empty -- the invariant is already violated at
  // rest by the time anything downstream checks it. Trimming first means a
  // whitespace-only externalOrgId now correctly fails .min(1) up front.
  externalIssuer: z.string().trim().url().max(500).optional(),
  externalOrgId: z.string().trim().min(1).max(200).optional(),
  // #1473: discriminates dual-identity 'partner' keys (default) from machine
  // 'service' keys linked to a registered_services row.
  // NOTE (PR 3): serviceContactEmail is personal data if not a role mailbox
  // and must be covered in user erasure / processing records when PR 3 lands.
  keyKind: z.enum(["partner", "service"]).default("partner"),
  serviceId: z.string().uuid().optional(),
  serviceName: z.string().trim().min(1).max(200).optional(),
  serviceContactEmail: z.string().trim().email().max(320).optional(),
  // Optional source slug for the integration contract (#1472/#1489); strict
  // subset of registered_services_source_slug_format CHECK (no leading/trailing
  // hyphen or consecutive "--", so slugs stay readable in URLs and logs).
  sourceSlug: z
    .string()
    .regex(
      /^[a-z0-9](?:[a-z0-9]|-(?!-)){0,62}[a-z0-9]$|^[a-z0-9]$/,
      "sourceSlug must be 1-64 lowercase alphanumeric or single hyphen characters (no leading, trailing, or consecutive hyphens)",
    )
    .optional(),
});

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const THREE_MONTHS_MS = API_KEY_PARTNER_TTL_DAYS * MS_PER_DAY;
const TWELVE_MONTHS_MS = API_KEY_SERVICE_TTL_DAYS * MS_PER_DAY;
const RESERVED_SERVICE_PREFIX = "service:";

export const createApiKeyHandler = factory.createHandlers(
  requireAuth(),
  requireRole("admin"),
  requireIntrospection(),
  zValidator("json", CreateApiKeySchema),
  async (c) => {
    const {
      name,
      scopes,
      applicationName,
      applicationDescription,
      applicationContactEmail,
      oidcClientId,
      externalIssuer,
      externalOrgId,
      keyKind,
      serviceId,
      serviceName,
      serviceContactEmail,
      sourceSlug,
    } = c.req.valid("json");
    const { tenantId, roles, userId } = c.get("auth");
    // M-2 (#1473): API keys must never mint other API keys — a role-format
    // admin key would otherwise be able to persist/escalate into partner or
    // service keys without a signed-in human.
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
    const isServiceKey = keyKind === "service";

    // #1562: since #1560 a service key's records store `service:<id>` as
    // their origin client id, and resolve-origin-display names any such
    // value from registered_services. A partner key minted with that prefix
    // would pose as one of the tenant's services. Rotation copies the client
    // id unchanged, so refusing it here closes every path.
    if (
      oidcClientId?.trim().toLowerCase().startsWith(RESERVED_SERVICE_PREFIX)
    ) {
      return c.json(
        {
          error: "VALIDATION_ERROR",
          message: `oidcClientId must not start with the reserved "${RESERVED_SERVICE_PREFIX}" prefix`,
        },
        422,
      );
    }

    // PR #545 review (PrabhuVijit, MUST FIX) -- stored separately from the
    // raw `externalIssuer` input. A trailing-slash variant
    // ("https://auth.example.com/") is a valid URL that passes every
    // validation branch below unchanged, but stored verbatim it breaks
    // verification three ways: the discovery fetch becomes a malformed
    // double-slash URL, the JWKS cache key differs from the no-slash form
    // (splitting an otherwise-identical issuer's cache), and jose's
    // `jwtVerify({ issuer })` requires an exact string match against the
    // token's `iss` claim, which real OIDC issuers essentially never emit
    // with a trailing slash. Because api_keys rows are immutable after
    // creation, an un-normalized value here means a key that creates
    // successfully (201) but 401s on every real use, fixable only by
    // revoking and recreating it. `.href` (not `.origin`, which strips the
    // path -- wrong for path-based issuers like Microsoft's
    // `.../tenant-id/v2.0`) canonicalizes case/default-port/percent-encoding
    // and drops a root-path's own trailing slash; the explicit `.replace`
    // covers a non-root path's trailing slash too (`.href` alone leaves
    // "https://x.com/foo/" as-is). Computed once here (before the malformed-
    // URL branch below, which already re-parses with its own try/catch) so
    // every later use -- the stored value -- is consistent.
    const normalizedExternalIssuer = externalIssuer
      ? new URL(externalIssuer).href.replace(/\/$/, "")
      : undefined;

    // ADR-008 Decision #6: stamps the format of the scopes actually supplied.
    // detectScopesFormat only throws on a mixed role/action array — checked
    // here (before any other validation) so a mixed array fails as a
    // structured 422, not a confusing downstream error.
    let scopesFormat;
    try {
      scopesFormat = detectScopesFormat(scopes);
    } catch (err) {
      return c.json(
        {
          error: "INVALID_SCOPES",
          message: err instanceof Error ? err.message : "Invalid scopes",
        },
        422,
      );
    }

    if (isServiceKey) {
      if (oidcClientId || externalIssuer || externalOrgId) {
        return c.json(
          {
            error: "VALIDATION_ERROR",
            message:
              "oidcClientId, externalIssuer, and externalOrgId are not allowed for service keys",
          },
          422,
        );
      }
      if (scopesFormat !== "action") {
        return c.json(
          {
            error: "INVALID_SCOPES",
            message:
              "Service keys require one or more entity:ticket:<verb> action scopes",
          },
          422,
        );
      }
      const unknown = unknownTicketActionScopes(scopes);
      if (unknown.length > 0) {
        return c.json(
          {
            error: "INVALID_SCOPES",
            message: `Unknown scope(s): ${unknown.join(", ")}`,
          },
          422,
        );
      }
      const hasInlineService =
        serviceName !== undefined ||
        serviceContactEmail !== undefined ||
        sourceSlug !== undefined;
      if (serviceId && hasInlineService) {
        return c.json(
          {
            error: "VALIDATION_ERROR",
            message:
              "Provide either serviceId or inline serviceName/serviceContactEmail/sourceSlug, not both",
          },
          422,
        );
      }
      if (!serviceId && (!serviceName || !serviceContactEmail)) {
        return c.json(
          {
            error: "VALIDATION_ERROR",
            message:
              "Service keys require either serviceId or both serviceName and serviceContactEmail",
          },
          422,
        );
      }
    } else {
      if (serviceId || serviceName || serviceContactEmail || sourceSlug) {
        return c.json(
          {
            error: "VALIDATION_ERROR",
            message:
              "serviceId, serviceName, serviceContactEmail, and sourceSlug only apply to service keys",
          },
          422,
        );
      }
    }

    if (scopesFormat === "role") {
      // Pre-existing internal-key path — unchanged, per this repo's own
      // "leave the old one as it is" decision on this feature. A role-format
      // key never goes through the dual-identity acting-person flow at all,
      // so an external-org mapping has nothing to attach to here — reject
      // rather than silently accept-and-drop the fields.
      if (externalIssuer || externalOrgId) {
        return c.json(
          {
            error: "VALIDATION_ERROR",
            message:
              "externalIssuer/externalOrgId only apply to action-scoped (third-party) keys",
          },
          422,
        );
      }
      const scopeError = scopeCeilingError(roles, scopes);
      if (scopeError) {
        return c.json({ error: "FORBIDDEN", message: scopeError }, 403);
      }
    } else if (!isServiceKey) {
      // docs/specs/third-party-key-external-org-mapping.md §I's 4-way
      // validation.
      if (externalOrgId && !externalIssuer) {
        return c.json(
          {
            error: "VALIDATION_ERROR",
            message: "externalOrgId requires externalIssuer to also be set",
          },
          422,
        );
      }
      if (externalIssuer) {
        // Security-review finding (docs/specs/third-party-key-external-org-mapping.md
        // Phase 2): a same-provider comparison via string/slash normalization
        // alone let a URL variant (different case, default port, etc.) of the
        // SAME origin slip through as "different," and — combined with no
        // egress check at all — meant an admin-supplied issuer pointed at an
        // internal/metadata address sailed straight into jwks.ts's discovery
        // fetch. Compare normalized URL origins (protocol + lowercased host +
        // port), and separately, unconditionally validate the issuer isn't a
        // private/reserved/malformed egress target regardless of which branch
        // below it falls into.
        let externalIssuerOrigin: string;
        try {
          externalIssuerOrigin = new URL(externalIssuer).origin;
        } catch {
          return c.json(
            {
              error: "VALIDATION_ERROR",
              message: "externalIssuer must be a valid URL",
            },
            422,
          );
        }
        const isPrimaryIdP =
          externalIssuerOrigin === new URL(env.ZITADEL_ISSUER).origin;
        if (isPrimaryIdP) {
          return c.json(
            {
              error: "VALIDATION_ERROR",
              message:
                "externalIssuer matches this platform's primary identity provider — omit externalIssuer/externalOrgId for a key that uses it",
            },
            422,
          );
        }
        if (!externalOrgId) {
          return c.json(
            {
              error: "ORG_MAPPING_REQUIRED",
              message:
                "This key's externalIssuer differs from the tenant's primary identity provider — externalOrgId is required so acting-person tokens from that issuer can be matched to this tenant",
            },
            422,
          );
        }
        try {
          await assertExternalIssuerEgressAllowed(externalIssuer);
        } catch (err) {
          return c.json(
            {
              error: "VALIDATION_ERROR",
              message:
                err instanceof Error
                  ? err.message
                  : "externalIssuer is not a permitted address",
            },
            422,
          );
        }
      }

      // ADR-012 Decision #3/spec R8: third-party (action-format) keys are
      // never gated by the creator's own role ceiling — the platform's real
      // action-scope system, enforced at request time as scope ∩ person's
      // RBAC ∩ tenant RLS, is the only ceiling that matters for this format.
      // What IS enforced here is that every scope string belongs to the
      // known vocabulary. Spec R8's "scopes must be non-empty" is already
      // guaranteed by construction: detectScopesFormat classifies an empty
      // array as "role" (never "action"), so this branch is unreachable with
      // an empty array in the first place.
      const unknown = unknownTicketActionScopes(scopes);
      if (unknown.length > 0) {
        return c.json(
          {
            error: "INVALID_SCOPES",
            message: `Unknown scope(s): ${unknown.join(", ")}`,
          },
          422,
        );
      }

      // Spec R7: a formal application record is mandatory for a third-party
      // partner key — these fields are optional at the schema level only so
      // the role-format and service-key paths don't need dummy values.
      if (!applicationName || !applicationContactEmail || !oidcClientId) {
        return c.json(
          {
            error: "VALIDATION_ERROR",
            message:
              "applicationName, applicationContactEmail, and oidcClientId are required for an action-scoped key",
          },
          422,
        );
      }
    }

    // Generate a cryptographically random key with a recognisable prefix.
    // The raw key is returned exactly once — after this the hash is all that
    // is stored.  The caller is responsible for storing it securely.
    const expiresAt = isServiceKey
      ? new Date(Date.now() + TWELVE_MONTHS_MS)
      : scopesFormat === "action"
        ? new Date(Date.now() + THREE_MONTHS_MS)
        : new Date(Date.now() + API_KEY_DEFAULT_TTL_DAYS * 24 * 60 * 60 * 1000);

    // Pre-check existing serviceId before spending CPU on argon2id hashing.
    if (isServiceKey && serviceId) {
      const [existingSvc] = await withTenantContext(tenantId, (tx) =>
        tx
          .select({
            id: registeredServices.id,
            status: registeredServices.status,
          })
          .from(registeredServices)
          .where(
            and(
              eq(registeredServices.id, serviceId),
              eq(registeredServices.tenantId, tenantId),
            ),
          )
          .limit(1),
      );
      if (!existingSvc) {
        return c.json(
          {
            error: "NOT_FOUND",
            message: "Registered service not found for this tenant",
          },
          404,
        );
      }
      if (existingSvc.status !== "active") {
        return c.json(
          {
            error: "SERVICE_DISABLED",
            message: "Cannot mint a key for a disabled service",
          },
          422,
        );
      }
    }

    const rawKey = `sk_live_${randomBytes(32).toString("base64url")}`;
    const keyHash = hashApiKey(rawKey);
    const keyHashArgon2 = await hashApiKeyArgon2(rawKey);

    // Spec R7/§V + migration 0068's own comment: the partial unique index
    // only excludes *revoked* keys from the uniqueness check, not
    // expired-but-not-yet-revoked ones (Postgres partial-index predicates
    // can't reference now()). An expired row therefore still holds its
    // Client ID as far as the DB index is concerned, even though the
    // platform's own invariant says an expired key's Client ID should be
    // reusable, same as a revoked one. Reconciled here: if the conflicting
    // row is actually expired, revoke it as part of reclaiming its Client ID
    // (it was already functionally dead — this just makes that formal) so
    // the DB insert below succeeds instead of hitting the unique-violation.
    // A conflicting row that is NOT expired is a real conflict and is
    // rejected.
    //
    // Runs on the bare `db` client (OUTSIDE withTenantContext), not the
    // tenant-scoped `tx` — a Zitadel Client ID identifies one external
    // application, not one tenant's registration of it (migration 0068's own
    // isolation test), so this check is deliberately global, not per-tenant.
    // Running it inside withTenantContext instead (as an earlier version of
    // this handler did) meant RLS's tenant_read policy hid every other
    // tenant's rows from the query entirely — an *expired* key belonging to
    // a different tenant would never be found and reclaimed, permanently
    // locking that Client ID out for the platform (review finding, PR #440
    // by PrabhuVijit). `db` connects as a superuser that bypasses RLS by
    // design (see client.ts's own comment on this), same precedent already
    // relied on by isTenantActive() for the same "this must see across
    // tenants" reason.
    if (scopesFormat === "action" && oidcClientId) {
      const [conflict] = await db
        .select({
          id: apiKeys.id,
          expiresAt: apiKeys.expiresAt,
        })
        .from(apiKeys)
        .where(
          and(
            eq(apiKeys.oidcClientId, oidcClientId),
            isNull(apiKeys.revokedAt),
            eq(apiKeys.oidcClientIdActive, true),
          ),
        );

      if (conflict) {
        const isExpired =
          conflict.expiresAt !== null && conflict.expiresAt <= new Date();
        if (!isExpired) {
          return c.json(
            {
              error: "CLIENT_ID_IN_USE",
              message:
                "This Zitadel Client ID is already registered to another active key",
            },
            409,
          );
        }
        await db
          .update(apiKeys)
          .set({
            revokedAt: new Date(),
            revokedBy: "system:expiry-reclaim",
          })
          .where(eq(apiKeys.id, conflict.id));
      }
    }

    // Migration 0087/0088's own comment: applicationName uniqueness is
    // tenant-scoped (unlike oidcClientId's global index above) -- two
    // different tenants can legitimately register their own "Zapier"
    // integration. Runs inside withTenantContext (RLS + the explicit
    // tenant_id filter below, both required per security.md) rather than on
    // the bare `db` client, since this check has no reason to see other
    // tenants' rows at all. Filtered to applicationNameActive rows only --
    // a rotation's dying predecessor keeps its applicationName and stays
    // non-revoked through its grace window, but rotate.ts already flipped
    // its applicationNameActive to false, so it correctly never counts as
    // a conflict against its own successor or anything else.
    if (scopesFormat === "action" && applicationName) {
      // PR #546 review (PrabhuVijit) -- was an unbounded fetch-all-then-
      // filter-in-JS scan; pushed the comparison into the same
      // lower(btrim(...)) form migration 0088's own unique index uses, plus
      // an explicit LIMIT, so this stays O(1) regardless of how many keys a
      // tenant has accumulated instead of degrading with tenant size.
      // Deliberately NOT normalizeApplicationName() here -- that also
      // collapses internal whitespace runs (for the client's own grouping
      // display), which lower(btrim()) does not; matching the DB's actual
      // transform exactly is what keeps this query's notion of "conflict"
      // consistent with the unique index that ultimately enforces it.
      // Both sides go through Postgres's own lower(btrim(...)) -- not a JS
      // .trim() on the right-hand side -- since JS .trim() strips a wider
      // whitespace set (tabs, newlines, etc.) than btrim()'s space-only
      // default, which could otherwise make this pre-check disagree with
      // what the real unique index (migration 0088) would actually allow.
      const [nameConflict] = await withTenantContext(tenantId, (tx) =>
        tx
          .select({
            id: apiKeys.id,
            oidcClientId: apiKeys.oidcClientId,
            expiresAt: apiKeys.expiresAt,
          })
          .from(apiKeys)
          .where(
            and(
              eq(apiKeys.tenantId, tenantId),
              isNull(apiKeys.revokedAt),
              eq(apiKeys.applicationNameActive, true),
              sql`lower(btrim(${apiKeys.applicationName})) = lower(btrim(${applicationName}))`,
            ),
          )
          .limit(1),
      );

      if (nameConflict && nameConflict.oidcClientId !== oidcClientId) {
        const isExpired =
          nameConflict.expiresAt !== null &&
          nameConflict.expiresAt <= new Date();
        if (!isExpired) {
          return c.json(
            {
              error: "APPLICATION_NAME_IN_USE",
              message: `An application named "${applicationName}" is already registered for this tenant — use a different name, or mint a new key under the existing application instead`,
            },
            409,
          );
        }
        await withTenantContext(tenantId, (tx) =>
          tx
            .update(apiKeys)
            .set({
              revokedAt: new Date(),
              revokedBy: "system:expiry-reclaim",
            })
            // PR #546 review (PrabhuVijit) -- explicit tenant_id filter is
            // security.md rule 1's primary guard; RLS via withTenantContext
            // is the second layer, not a substitute for it.
            .where(
              and(
                eq(apiKeys.id, nameConflict.id),
                eq(apiKeys.tenantId, tenantId),
              ),
            ),
        );
      }
    }

    try {
      const created = await withTenantContext(tenantId, async (tx) => {
        let resolvedServiceId: string | null = null;
        if (isServiceKey) {
          if (serviceId) {
            const [svc] = await tx
              .select({
                id: registeredServices.id,
                status: registeredServices.status,
              })
              .from(registeredServices)
              .where(
                and(
                  eq(registeredServices.id, serviceId),
                  eq(registeredServices.tenantId, tenantId),
                ),
              )
              .limit(1);
            if (!svc) {
              throw new ServiceNotFoundError();
            }
            if (svc.status !== "active") {
              throw new ServiceDisabledError();
            }
            resolvedServiceId = svc.id;
          } else {
            if (!serviceName || !serviceContactEmail) {
              throw new Error(
                "serviceName and serviceContactEmail are required for inline registration",
              );
            }
            let newService;
            try {
              // If claiming a released sourceSlug that already has closed work
              // items, stamp the DB-clock transfer cutoff so pre-claim closed
              // items stay read-only to the new service (D3 / R2).
              let hasPriorClosedItems = false;
              if (sourceSlug !== undefined) {
                const [closedItem] = await tx
                  .select({ id: entityInstances.id })
                  .from(entityInstances)
                  .where(
                    and(
                      eq(entityInstances.tenantId, tenantId),
                      eq(entityInstances.sourceSystem, sourceSlug),
                      isNotNull(entityInstances.closedAt),
                    ),
                  )
                  .limit(1);
                hasPriorClosedItems = Boolean(closedItem);
              }
              [newService] = await tx
                .insert(registeredServices)
                .values({
                  tenantId,
                  name: serviceName,
                  sourceSlug: sourceSlug ?? null,
                  ...(hasPriorClosedItems
                    ? { sourceSlugTransferredAt: sql`now()` }
                    : {}),
                  contactEmail: serviceContactEmail,
                  status: "active",
                  createdBy: userId,
                })
                .returning({
                  id: registeredServices.id,
                  name: registeredServices.name,
                  sourceSlug: registeredServices.sourceSlug,
                  contactEmail: registeredServices.contactEmail,
                  status: registeredServices.status,
                });
            } catch (err) {
              if (
                isUniqueViolation(
                  err,
                  "registered_services_tenant_name_active_unique",
                )
              ) {
                throw new ServiceNameInUseError();
              }
              if (
                isUniqueViolation(
                  err,
                  "registered_services_tenant_source_slug_unique",
                )
              ) {
                throw new SourceSlugInUseError();
              }
              throw err;
            }
            if (!newService) {
              throw new Error("registered_services insert returned no row");
            }
            resolvedServiceId = newService.id;
            await writeAuditEntry(tx, {
              tenantId,
              actorId: userId,
              actorType: "user",
              resourceType: "registered_service",
              resourceId: newService.id,
              action: "created",
              afterSnapshot: {
                name: newService.name,
                sourceSlug: newService.sourceSlug,
                contactEmail: newService.contactEmail,
                status: newService.status,
              },
            });
          }
        }

        let row;
        try {
          [row] = await tx
            .insert(apiKeys)
            .values({
              tenantId,
              name,
              keyHash,
              keyHashArgon2,
              scopes,
              scopesFormat,
              createdBy: userId,
              expiresAt,
              ...(isServiceKey
                ? {
                    keyKind: "service" as const,
                    serviceId: resolvedServiceId,
                  }
                : scopesFormat === "action"
                  ? {
                      applicationName,
                      applicationDescription,
                      applicationContactEmail,
                      oidcClientId,
                      externalIssuer: normalizedExternalIssuer,
                      externalOrgId,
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
              externalIssuer: apiKeys.externalIssuer,
              externalOrgId: apiKeys.externalOrgId,
              keyKind: apiKeys.keyKind,
              serviceId: apiKeys.serviceId,
            });
        } catch (err) {
          // Defense-in-depth for the race the pre-insert conflict check above
          // can't fully close: two concurrent requests for the same Client ID
          // can both pass that check before either has inserted. Whichever
          // insert loses the race hits the DB's own unique-violation — caught
          // here and translated to the same clean 409 a pre-check-caught
          // conflict gets, rather than leaking a raw DB error as an unhandled
          // 500.
          if (isUniqueViolation(err, "api_keys_oidc_client_id_active_unique")) {
            throw new ClientIdInUseError();
          }
          // Same race the pre-insert conflict check above can't fully close
          // (two concurrent requests for the same normalized name), closed
          // by migration 0087's own unique index.
          if (
            isUniqueViolation(
              err,
              "api_keys_tenant_application_name_active_unique",
            )
          ) {
            throw new ApplicationNameInUseError();
          }
          // Migrations 0070/0071's CHECK constraints bound application_name/
          // application_description/application_contact_email/
          // oidc_client_id at the DB layer with the same limits this
          // schema's .max() already enforces — every one of them is named
          // api_keys_<column>_length (verified: no other constraint on this
          // table ends in _length), so matching the suffix covers all four
          // without hardcoding each name. Defense-in-depth for the two
          // bounds ever drifting apart, not an expected path today.
          if (isCheckViolation(err, (name) => name.endsWith("_length"))) {
            throw new FieldTooLongError();
          }
          throw err;
        }
        if (!row) {
          throw new Error("api_keys insert returned no row");
        }

        // ADR-008 Decision #2: key creation previously wrote no audit entry
        // at all — the "traces back to a human" claim was already false for
        // the api_key principal that exists today.
        await writeAuditEntry(tx, {
          tenantId,
          actorId: userId,
          actorType: "user",
          resourceType: "api_key",
          resourceId: row.id,
          action: "created",
          afterSnapshot: {
            name,
            scopes,
            scopesFormat,
            expiresAt,
            keyKind,
            ...(resolvedServiceId ? { serviceId: resolvedServiceId } : {}),
          },
        });

        return row;
      });

      return c.json(
        {
          data: {
            ...created,
            // Raw key is only returned here — it cannot be recovered later
            key: rawKey,
          },
        },
        201,
      );
    } catch (err) {
      if (err instanceof ClientIdInUseError) {
        return c.json(
          {
            error: "CLIENT_ID_IN_USE",
            message:
              "This Zitadel Client ID is already registered to another active key",
          },
          409,
        );
      }
      if (err instanceof FieldTooLongError) {
        return c.json(
          {
            error: "VALIDATION_ERROR",
            message: "One or more fields exceeds its maximum length",
          },
          422,
        );
      }
      if (err instanceof ApplicationNameInUseError) {
        return c.json(
          {
            error: "APPLICATION_NAME_IN_USE",
            message: `An application named "${applicationName ?? ""}" is already registered for this tenant — use a different name, or mint a new key under the existing application instead`,
          },
          409,
        );
      }
      if (err instanceof ServiceNotFoundError) {
        return c.json(
          {
            error: "NOT_FOUND",
            message: "Registered service not found for this tenant",
          },
          404,
        );
      }
      if (err instanceof ServiceDisabledError) {
        return c.json(
          {
            error: "SERVICE_DISABLED",
            message: "Cannot mint a key for a disabled service",
          },
          422,
        );
      }
      if (err instanceof ServiceNameInUseError) {
        return c.json(
          {
            error: "SERVICE_NAME_IN_USE",
            message: `A service named "${serviceName ?? ""}" is already active for this tenant`,
          },
          409,
        );
      }
      if (err instanceof SourceSlugInUseError) {
        return c.json(
          {
            error: "SOURCE_SLUG_IN_USE",
            message: `Source slug "${sourceSlug ?? ""}" is already reserved for this tenant`,
          },
          409,
        );
      }
      throw err;
    }
  },
);

class ClientIdInUseError extends Error {}
class FieldTooLongError extends Error {}
class ApplicationNameInUseError extends Error {}
class ServiceNotFoundError extends Error {}
class ServiceDisabledError extends Error {}
class ServiceNameInUseError extends Error {}
class SourceSlugInUseError extends Error {}
