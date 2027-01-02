import { request as nodeHttpRequest } from "node:http";
import { request as nodeHttpsRequest } from "node:https";
import { createPrivateKey } from "node:crypto";
import { importPKCS8, SignJWT } from "jose";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { env } from "@platform/config";
import { db, tenants } from "@platform/db";
import { logger } from "@platform/logger";

// Moved here (from apps/api/src/lib/zitadel-management.ts) so both apps/api
// and apps/worker can reach it — apps/* may only depend on packages/*, never
// on another app, and the notification hub's outbound-handoff worker
// (apps/worker) needs getUserById to resolve a recipient's email. apps/api's
// old path now just re-exports from here, so its existing call sites and
// test mocks (which vi.mock the "../../lib/zitadel-management.js" path) are
// unaffected.

// ── Types ─────────────────────────────────────────────────────────────────────

const ServiceAccountKeySchema = z.object({
  type: z.string(),
  keyId: z.string(),
  key: z.string(),
  userId: z.string(),
  expirationDate: z.string().optional(),
});

export type ServiceAccountKey = z.infer<typeof ServiceAccountKeySchema>;

interface ZitadelRole {
  key: string;
  displayName: string;
  group: string;
}

export interface OrgUser {
  userId: string;
  email: string;
  emailVerified?: boolean;
  displayName: string;
  loginName: string;
  /** E.164 phone number from Zitadel's human.phone.phone, if set. */
  phone: string | undefined;
}

// docs/specs/org-directory.md §C "metadata key contract" -- exactly these three
// keys, case-sensitive. Any other/misspelled metadata key on the user is
// ignored. `title` (job title) joined this list during PR3 implementation --
// Zitadel's human profile has no native job-title field, so it's read as
// metadata for the same reason department is: free text, sync-time only.
const ORG_METADATA_KEYS = ["manager_id", "department", "title"] as const;

export interface OrgMetadata {
  managerId: string | null;
  department: string | null;
  title: string | null;
}

interface ZitadelMetadataEntry {
  key: string;
  // Zitadel returns metadata values base64-encoded.
  value: string;
}

// Exported (pure, no network) so the key-filtering/base64-decode contract can be unit
// tested directly, without mocking node:http for the surrounding request plumbing.
export function parseOrgMetadataEntries(
  entries: ZitadelMetadataEntry[],
): OrgMetadata {
  const byKey = new Map<string, string>();
  for (const entry of entries) {
    if (
      !ORG_METADATA_KEYS.includes(
        entry.key as (typeof ORG_METADATA_KEYS)[number],
      )
    )
      continue;
    byKey.set(entry.key, Buffer.from(entry.value, "base64").toString("utf8"));
  }
  return {
    managerId: byKey.get("manager_id") ?? null,
    department: byKey.get("department") ?? null,
    title: byKey.get("title") ?? null,
  };
}

// ── Token cache ───────────────────────────────────────────────────────────────

let _cachedToken: string | null = null;
let _tokenExpiresAt = 0;

// ── Role / user cache ─────────────────────────────────────────────────────────

let _cachedRoles: string[] | null = null;
let _rolesExpiresAt = 0;
interface UserCacheEntry {
  users: OrgUser[];
  expiresAt: number;
}
// Values may be a settled entry or an in-flight Promise (single-flight guard).
const _usersCache = new Map<string, UserCacheEntry | Promise<OrgUser[]>>();
const CACHE_TTL_MS = 5 * 60 * 1000;

// ── URL helpers ───────────────────────────────────────────────────────────────
//
// ZITADEL_ISSUER is http://localhost:8080 (what the browser sees / JWT iss claim).
// Inside Docker the backend container must reach Zitadel via the Docker service name.
// We derive the internal base URL from ZITADEL_INTROSPECTION_URL which is already
// set to http://zitadel:8080/... in docker-compose — no extra env var needed.

function internalBase(): string {
  try {
    return new URL(env.ZITADEL_INTROSPECTION_URL).origin;
  } catch {
    return env.ZITADEL_ISSUER;
  }
}

function issuerHost(): string {
  try {
    return new URL(env.ZITADEL_ISSUER).hostname;
  } catch {
    return "localhost";
  }
}

// ── node:http helpers (allows custom Host header — fetch forbids it) ───────────

function httpPost(
  url: string,
  host: string,
  headers: Record<string, string>,
  body: string,
): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const isHttps = parsed.protocol === "https:";
    const requestFn = isHttps ? nodeHttpsRequest : nodeHttpRequest;
    const buf = Buffer.from(body, "utf8");
    const req = requestFn(
      {
        hostname: parsed.hostname,
        port: parsed.port ? parseInt(parsed.port, 10) : isHttps ? 443 : 80,
        path: parsed.pathname + parsed.search,
        method: "POST",
        headers: {
          ...headers,
          Host: host,
          "Content-Length": buf.length.toString(),
        },
      },
      (res) => {
        let data = "";
        res.on("data", (chunk: Buffer) => {
          data += chunk.toString();
        });
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, text: data }),
        );
      },
    );
    req.setTimeout(10_000, () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.write(buf);
    req.end();
  });
}

function httpGet(
  url: string,
  host: string,
  headers: Record<string, string>,
): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const isHttps = parsed.protocol === "https:";
    const requestFn = isHttps ? nodeHttpsRequest : nodeHttpRequest;
    const req = requestFn(
      {
        hostname: parsed.hostname,
        port: parsed.port ? parseInt(parsed.port, 10) : isHttps ? 443 : 80,
        path: parsed.pathname + parsed.search,
        method: "GET",
        headers: {
          ...headers,
          Host: host,
        },
      },
      (res) => {
        let data = "";
        res.on("data", (chunk: Buffer) => {
          data += chunk.toString();
        });
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, text: data }),
        );
      },
    );
    req.setTimeout(10_000, () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.end();
  });
}

function httpDelete(
  url: string,
  host: string,
  headers: Record<string, string>,
): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const isHttps = parsed.protocol === "https:";
    const requestFn = isHttps ? nodeHttpsRequest : nodeHttpRequest;
    const req = requestFn(
      {
        hostname: parsed.hostname,
        port: parsed.port ? parseInt(parsed.port, 10) : isHttps ? 443 : 80,
        path: parsed.pathname + parsed.search,
        method: "DELETE",
        headers: {
          ...headers,
          Host: host,
        },
      },
      (res) => {
        let data = "";
        res.on("data", (chunk: Buffer) => {
          data += chunk.toString();
        });
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, text: data }),
        );
      },
    );
    req.setTimeout(10_000, () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.end();
  });
}

let _discoveredIssuer: string | null = null;

async function discoverIssuer(): Promise<string> {
  if (_discoveredIssuer) return _discoveredIssuer;
  try {
    const url = `${internalBase()}/.well-known/openid-configuration`;
    const res = await httpGet(url, issuerHost(), {});
    if (res.status === 200) {
      const data = JSON.parse(res.text) as { issuer: string };
      if (data.issuer) {
        _discoveredIssuer = data.issuer;
        return _discoveredIssuer;
      }
    }
  } catch (err) {
    logger.warn(
      { err },
      "Failed to discover Zitadel issuer dynamically, falling back to ZITADEL_ISSUER",
    );
  }
  return env.ZITADEL_ISSUER;
}

// ── Parse service account key ─────────────────────────────────────────────────
// Tries ZITADEL_SERVICE_ACCOUNT_KEY (raw JSON) first, then ZITADEL_KEY_JSON
// (base64-encoded JSON written by bootstrap).

function parseServiceAccountKey(): ServiceAccountKey | null {
  const rawDirect = env.ZITADEL_SERVICE_ACCOUNT_KEY;
  const rawB64 = env.ZITADEL_KEY_JSON;
  const raw =
    rawDirect ??
    (rawB64 ? Buffer.from(rawB64, "base64").toString("utf8") : undefined);
  if (!raw) return null;

  try {
    return ServiceAccountKeySchema.parse(JSON.parse(raw));
  } catch {
    logger.error(
      { keyConfigured: !!raw },
      "Failed to parse service account key — invalid JSON or missing fields",
    );
    return null;
  }
}

/**
 * T4 (docs/specs/multi-org-sandbox.md, ADR-022) -- the sandbox-provisioning credential,
 * deliberately separate from parseServiceAccountKey() above (which backs every
 * read-oriented Management API call in this file: listOrgUsers, listUserRolesByUserId,
 * getOrgMetadataForUser, etc). Provisioning needs to CREATE orgs and human users, a strictly
 * more dangerous capability than the read-only calls the other key is used for -- a
 * compromise or bug in one credential's usage should not carry the other's scope for free.
 *
 * This function only parses the key; it does not yet exchange it for an access token or
 * cache one (unlike getAccessToken above) -- that lives with Phase 2's T7 provisioning job,
 * the first and only caller. Returns null (never throws) the same way
 * parseServiceAccountKey does, so a missing/misconfigured credential surfaces as "cannot
 * provision" rather than crashing whatever process checks for it.
 */
export function parseProvisioningServiceAccountKey(): ServiceAccountKey | null {
  const rawDirect = env.ZITADEL_PROVISIONING_SERVICE_ACCOUNT_KEY;
  const rawB64 = env.ZITADEL_PROVISIONING_KEY_JSON;
  const raw =
    rawDirect ??
    (rawB64 ? Buffer.from(rawB64, "base64").toString("utf8") : undefined);
  if (!raw) return null;

  try {
    return ServiceAccountKeySchema.parse(JSON.parse(raw));
  } catch {
    logger.error(
      { keyConfigured: !!raw },
      "Failed to parse provisioning service account key — invalid JSON or missing fields",
    );
    return null;
  }
}

// ── Get access token (JWT bearer → OAuth token exchange) ──────────────────────

async function getAccessToken(): Promise<string | null> {
  const now = Date.now();
  if (_cachedToken && now < _tokenExpiresAt - 30_000) return _cachedToken;

  const keyConfig = parseServiceAccountKey();
  if (!keyConfig) return null;

  try {
    // Zitadel may return PKCS#1 ("BEGIN RSA PRIVATE KEY") or PKCS#8 ("BEGIN PRIVATE KEY").
    // importPKCS8 only handles PKCS#8 — normalise via Node's createPrivateKey which accepts both.
    const exportedKey = keyConfig.key.includes("BEGIN PRIVATE KEY")
      ? keyConfig.key
      : createPrivateKey(keyConfig.key).export({
          type: "pkcs8",
          format: "pem",
        });
    // exportedKey is string when input is already PKCS#8, Buffer otherwise
    const keyPem =
      typeof exportedKey === "string"
        ? exportedKey
        : (exportedKey as Buffer).toString("utf8");
    const issuer = await discoverIssuer();
    const privateKey = await importPKCS8(keyPem, "RS256");
    const assertion = await new SignJWT({})
      .setProtectedHeader({ alg: "RS256", kid: keyConfig.keyId })
      .setIssuedAt()
      .setIssuer(keyConfig.userId)
      .setSubject(keyConfig.userId)
      .setAudience(issuer)
      .setExpirationTime("1h")
      .sign(privateKey);

    // Use internal Docker URL for the token exchange; send Host matching EXTERNALDOMAIN
    const tokenUrl = `${internalBase()}/oauth/v2/token`;
    logger.info(
      { tokenUrl, issuer, keyUserId: keyConfig.userId },
      "getAccessToken: exchanging service account JWT",
    );
    const result = await httpPost(
      tokenUrl,
      issuerHost(),
      { "Content-Type": "application/x-www-form-urlencoded" },
      new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        scope:
          "openid profile email urn:zitadel:iam:org:project:id:zitadel:aud",
        assertion,
      }).toString(),
    );

    if (result.status < 200 || result.status >= 300) {
      // Never log the raw response body -- it's an unvetted external payload
      // that may carry provider-specific diagnostic detail we don't control.
      logger.error({ status: result.status }, "Zitadel token exchange failed");
      return null;
    }

    const data = JSON.parse(result.text) as {
      access_token: string;
      expires_in: number;
    };
    _cachedToken = data.access_token;
    _tokenExpiresAt = now + data.expires_in * 1000;
    return _cachedToken;
  } catch (err) {
    logger.error({ err }, "Failed to obtain Zitadel service account token");
    return null;
  }
}

// ── Get provisioning access token (T7) ──────────────────────────────────────────
// Deliberately its own cache, separate from getAccessToken's — the provisioning
// credential (parseProvisioningServiceAccountKey) is a strictly more dangerous scope
// (can CREATE orgs/users) than the read-only one, so a bug in one token's caching must
// never bleed into the other's lifetime.

let _cachedProvisioningToken: string | null = null;
let _provisioningTokenExpiresAt = 0;

async function getProvisioningAccessToken(): Promise<string | null> {
  const now = Date.now();
  if (_cachedProvisioningToken && now < _provisioningTokenExpiresAt - 30_000)
    return _cachedProvisioningToken;

  const keyConfig = parseProvisioningServiceAccountKey();
  if (!keyConfig) {
    // A malformed key is already logged by the parser; an absent one used to make
    // createOrg/createHumanUser/deleteOrg fail with nothing in the logs.
    if (
      !env.ZITADEL_PROVISIONING_SERVICE_ACCOUNT_KEY &&
      !env.ZITADEL_PROVISIONING_KEY_JSON
    ) {
      logger.error(
        {},
        "Sandbox provisioning key not configured -- set ZITADEL_PROVISIONING_KEY_JSON (base64) or ZITADEL_PROVISIONING_SERVICE_ACCOUNT_KEY",
      );
    }
    return null;
  }

  try {
    const exportedKey = keyConfig.key.includes("BEGIN PRIVATE KEY")
      ? keyConfig.key
      : createPrivateKey(keyConfig.key).export({
          type: "pkcs8",
          format: "pem",
        });
    const keyPem =
      typeof exportedKey === "string"
        ? exportedKey
        : (exportedKey as Buffer).toString("utf8");
    const issuer = await discoverIssuer();
    const privateKey = await importPKCS8(keyPem, "RS256");
    const assertion = await new SignJWT({})
      .setProtectedHeader({ alg: "RS256", kid: keyConfig.keyId })
      .setIssuedAt()
      .setIssuer(keyConfig.userId)
      .setSubject(keyConfig.userId)
      .setAudience(issuer)
      .setExpirationTime("1h")
      .sign(privateKey);

    const tokenUrl = `${internalBase()}/oauth/v2/token`;
    const result = await httpPost(
      tokenUrl,
      issuerHost(),
      { "Content-Type": "application/x-www-form-urlencoded" },
      new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        scope:
          "openid profile email urn:zitadel:iam:org:project:id:zitadel:aud",
        assertion,
      }).toString(),
    );

    if (result.status < 200 || result.status >= 300) {
      // Never log the raw response body -- it's an unvetted external payload.
      logger.error(
        { status: result.status },
        "Zitadel provisioning token exchange failed",
      );
      return null;
    }

    const data = JSON.parse(result.text) as {
      access_token: string;
      expires_in: number;
    };
    _cachedProvisioningToken = data.access_token;
    _provisioningTokenExpiresAt = now + data.expires_in * 1000;
    return _cachedProvisioningToken;
  } catch (err) {
    logger.error(
      { err },
      "Failed to obtain Zitadel provisioning service account token",
    );
    return null;
  }
}

// ── Create org / human user (T7) ─────────────────────────────────────────────────
// Both use the provisioning credential above, never the read-only one. Zitadel org names and
// usernames are unique instance-wide; emails are not unique (T5, #915) -- an
// "already exists"/"already taken" response is surfaced as a typed conflict so T7's
// provisioning job can retry with a fresh candidate from sandbox-org-template.ts,
// rather than this function retrying internally (the caller owns the retry budget and
// the candidate generation, this function only reports what happened).
//
// isConflictResponse checks both the plain REST 409 and Zitadel's own gRPC-gateway
// error shape (`code: 6` / FailedPrecondition, or an AlreadyExists message). On Zitadel
// v4.15.1 a duplicate org name and a duplicate username (also across orgs) both answer 409
// with `code: 6` (T5, #915), so the 409 branch is the one that fires; the body checks are
// kept for a gateway that answers another 4xx, and were not exercised. Treating either as a
// conflict is the safer default: worst case is an extra, harmless retry with a fresh
// candidate, whereas under-detecting a conflict would surface a real collision as a
// hard failure instead of a retry.
function isConflictResponse(status: number, text: string): boolean {
  if (status === 409) return true;
  if (status < 400 || status >= 500) return false;
  try {
    const body = JSON.parse(text) as { code?: number; message?: string };
    if (body.code === 6) return true;
    if (
      typeof body.message === "string" &&
      /already ?exists/i.test(body.message)
    )
      return true;
  } catch {
    // Non-JSON body -- fall through to "not a conflict".
  }
  return false;
}

export interface CreateOrgResult {
  ok: true;
  orgId: string;
}
export interface CreateOrgConflict {
  ok: false;
  conflict: true;
}
export interface CreateOrgFailure {
  ok: false;
  conflict: false;
}

export async function createOrg(
  name: string,
): Promise<CreateOrgResult | CreateOrgConflict | CreateOrgFailure> {
  const token = await getProvisioningAccessToken();
  if (!token) return { ok: false, conflict: false };

  try {
    const url = `${internalBase()}/v2/organizations`;
    const result = await httpPost(
      url,
      issuerHost(),
      { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      JSON.stringify({ name }),
    );

    if (isConflictResponse(result.status, result.text))
      return { ok: false, conflict: true };
    if (result.status < 200 || result.status >= 300) {
      // Never log the raw response body -- see comment in getAccessToken.
      logger.error(
        { status: result.status, name },
        "createOrg: Zitadel org creation failed",
      );
      return { ok: false, conflict: false };
    }

    const data = JSON.parse(result.text) as { organizationId?: string };
    if (!data.organizationId) return { ok: false, conflict: false };
    return { ok: true, orgId: data.organizationId };
  } catch (err) {
    logger.error({ err, name }, "Failed to create Zitadel organization");
    return { ok: false, conflict: false };
  }
}

/**
 * T11 (docs/specs/multi-org-sandbox.md) — rollback for partial provisioning failure.
 * `DELETE /v2/organizations/{organization_id}` (Zitadel's v2 Organization Service,
 * confirmed via https://zitadel.com/docs/reference/api/org/zitadel.org.v2.OrganizationService.DeleteOrganization)
 * deletes the org AND all its resources (users, projects, grants) in one call -- so the
 * caller never needs to delete the admin/member accounts individually before this.
 */
export async function deleteOrg(orgId: string): Promise<boolean> {
  const token = await getProvisioningAccessToken();
  if (!token) return false;

  try {
    const url = `${internalBase()}/v2/organizations/${orgId}`;
    const result = await httpDelete(url, issuerHost(), {
      Authorization: `Bearer ${token}`,
    });
    return result.status >= 200 && result.status < 300;
  } catch (err) {
    logger.error({ err, orgId }, "Failed to delete Zitadel organization");
    return false;
  }
}

export interface CreateHumanUserInput {
  orgId: string;
  /**
   * Login username. Omitted: Zitadel uses the email (its default). Sandboxes set the email's
   * local part so seeded accounts can sign in with just that -- valid because the sandbox
   * orgs' domain policy has userLoginMustBeDomain off, which also makes it instance-unique.
   */
  username?: string;
  email: string;
  givenName: string;
  familyName: string;
  password: string;
}

export interface CreateHumanUserResult {
  ok: true;
  userId: string;
}
export interface CreateHumanUserConflict {
  ok: false;
  conflict: true;
}
export interface CreateHumanUserFailure {
  ok: false;
  conflict: false;
}

/**
 * isEmailVerified: true, changeRequired: false -- R3's revised criterion (2026-10-07):
 * seeded accounts are never forced through a password-change screen, since most of them
 * exist only to populate the org chart and are never logged into.
 */
export async function createHumanUser(
  input: CreateHumanUserInput,
): Promise<
  CreateHumanUserResult | CreateHumanUserConflict | CreateHumanUserFailure
> {
  const token = await getProvisioningAccessToken();
  if (!token) return { ok: false, conflict: false };

  try {
    const url = `${internalBase()}/v2/users/human`;
    const payload = {
      organization: { orgId: input.orgId },
      ...(input.username ? { username: input.username } : {}),
      profile: {
        givenName: input.givenName,
        familyName: input.familyName,
      },
      email: { email: input.email, isVerified: true },
      password: { password: input.password, changeRequired: false },
    };
    const result = await httpPost(
      url,
      issuerHost(),
      { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      JSON.stringify(payload),
    );

    if (isConflictResponse(result.status, result.text))
      return { ok: false, conflict: true };
    if (result.status < 200 || result.status >= 300) {
      // Never log the raw response body -- see comment in getAccessToken.
      logger.error(
        { status: result.status, orgId: input.orgId },
        "createHumanUser: Zitadel user creation failed",
      );
      return { ok: false, conflict: false };
    }

    const data = JSON.parse(result.text) as { userId?: string };
    if (!data.userId) return { ok: false, conflict: false };
    return { ok: true, userId: data.userId };
  } catch (err) {
    logger.error(
      { err, orgId: input.orgId },
      "Failed to create Zitadel human user",
    );
    return { ok: false, conflict: false };
  }
}

// ── Sandbox sign-in: project grant + role authorizations ─────────────────────

/**
 * Roles a sandbox org may hand out on the OpenWind project. All three are granted so a sandbox
 * admin can later promote a seeded user to agent from Zitadel; provisioning itself only
 * assigns admin and user (docs/specs/multi-org-sandbox.md R3).
 */
export const SANDBOX_GRANTED_ROLE_KEYS = ["admin", "agent", "user"] as const;

function sandboxProjectId(): string | undefined {
  return env.ZITADEL_PROJECT_ID ?? env.ZITADEL_AUDIENCE;
}

async function provisioningPost(
  path: string,
  payload: unknown,
  logContext: Record<string, unknown>,
  failureMessage: string,
  // Statuses to treat as success, for calls that are meant to be idempotent (a delete of
  // something already gone).
  alsoOkStatuses: readonly number[] = [],
): Promise<boolean> {
  const token = await getProvisioningAccessToken();
  if (!token) return false;
  try {
    const result = await httpPost(
      `${internalBase()}${path}`,
      issuerHost(),
      { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      JSON.stringify(payload),
    );
    // "Already exists" means the grant we asked for is in place. Provisioning always works on
    // a freshly created org and users, so this isn't expected to happen; if it ever does, the
    // existing grant is on that same org/user, which is the state we wanted.
    if (isConflictResponse(result.status, result.text)) return true;
    if (alsoOkStatuses.includes(result.status)) {
      // A 404 can mean the thing was already gone or that the user itself does not exist, and
      // the status alone cannot tell them apart, so leave a trace.
      logger.warn(
        { status: result.status, ...logContext },
        `${failureMessage} (status accepted as already done)`,
      );
      return true;
    }
    if (result.status < 200 || result.status >= 300) {
      // Never log the raw response body -- see comment in getAccessToken.
      logger.error({ status: result.status, ...logContext }, failureMessage);
      return false;
    }
    return true;
  } catch (err) {
    logger.error({ err, ...logContext }, failureMessage);
    return false;
  }
}

/**
 * Grants the OpenWind project (owned by the main org) to a sandbox org, so the sandbox's users
 * can be authorized on it -- without a grant, Zitadel's "check authorization on
 * authentication" project setting refuses their sign-in (APP-asb43). Zitadel v2
 * ProjectService.CreateProjectGrant, needs project.grant.create (covered by the provisioning
 * service account's IAM_ORG_MANAGER).
 */
export async function grantProjectToOrg(orgId: string): Promise<boolean> {
  const projectId = sandboxProjectId();
  if (!projectId) {
    logger.error(
      { orgId },
      "grantProjectToOrg: ZITADEL_PROJECT_ID / ZITADEL_AUDIENCE is not set",
    );
    return false;
  }
  return provisioningPost(
    "/zitadel.project.v2.ProjectService/CreateProjectGrant",
    {
      projectId,
      grantedOrganizationId: orgId,
      roleKeys: [...SANDBOX_GRANTED_ROLE_KEYS],
    },
    { orgId, projectId },
    "grantProjectToOrg: Zitadel project grant failed",
  );
}

/**
 * Gives a user role(s) on the OpenWind project through their org's project grant. Zitadel v2
 * AuthorizationService.CreateAuthorization: `organizationId` is the org holding the grant
 * (the sandbox org), needs user.grant.write.
 */
export async function authorizeUser(
  userId: string,
  orgId: string,
  roleKeys: (typeof SANDBOX_GRANTED_ROLE_KEYS)[number][],
): Promise<boolean> {
  // Typed, and checked at runtime too: this runs with the IAM_ORG_MANAGER provisioning
  // credential, so it must never be usable to hand out superadmin / platform_admin
  // (security review of the sandbox sign-in change).
  const allowed: readonly string[] = SANDBOX_GRANTED_ROLE_KEYS;
  if (roleKeys.length === 0 || roleKeys.some((r) => !allowed.includes(r))) {
    logger.error(
      { userId, orgId, roleKeys },
      "authorizeUser: refused a role outside the sandbox allowlist",
    );
    return false;
  }
  const projectId = sandboxProjectId();
  if (!projectId) {
    logger.error(
      { userId, orgId },
      "authorizeUser: ZITADEL_PROJECT_ID / ZITADEL_AUDIENCE is not set",
    );
    return false;
  }
  return provisioningPost(
    "/zitadel.authorization.v2.AuthorizationService/CreateAuthorization",
    { userId, projectId, organizationId: orgId, roleKeys },
    { userId, orgId, projectId },
    "authorizeUser: Zitadel authorization failed",
  );
}

// GetUserByID reports the user's organisation as `resourceOwner` in `user.details` and in `details`
// (checked live on v4.20.6, #1339).
const UserOwnerSchema = z.object({
  details: z.object({ resourceOwner: z.string().optional() }).optional(),
  user: z
    .object({
      details: z.object({ resourceOwner: z.string().optional() }).optional(),
    })
    .optional(),
});

const ExistingAuthorizationsSchema = z.object({
  authorizations: z
    .array(
      z.object({
        id: z.string(),
        project: z.object({ id: z.string() }).optional(),
        organization: z.object({ id: z.string() }).optional(),
        roles: z.array(z.object({ key: z.string() })).default([]),
      }),
    )
    .default([]),
});

/**
 * Makes sure a user holds the given roles on the OpenWind project in their org, whether or not they
 * already have an authorization. `authorizeUser` treats "already exists" as done, which is right for
 * a freshly created account but not for one that already holds another role: Zitadel answers 409
 * `already_exists` for any second authorization on the same user, project and org, and does not add
 * the role (checked live on v4.20.6, #1301). A sandbox persona already holds `user`, so granting it
 * `agent` or `admin` has to add to that authorization, keeping the roles it holds.
 *
 * It can grant `admin` with the provisioning service account, so it checks its own target instead of
 * trusting the caller (review of #1327): the organisation must belong to a sandbox tenant, and the user's
 * resource owner in Zitadel must be that organisation. It cannot be pointed at a real customer's
 * organisation or at a user of another one. The grant is read-modify-write: two runs at the same moment can
 * each drop the role the other added, which is fine for an operator command.
 */
export async function ensureSandboxUserRoles(
  userId: string,
  orgId: string,
  roleKeys: (typeof SANDBOX_GRANTED_ROLE_KEYS)[number][],
): Promise<boolean> {
  const allowed: readonly string[] = SANDBOX_GRANTED_ROLE_KEYS;
  if (roleKeys.length === 0 || roleKeys.some((r) => !allowed.includes(r))) {
    logger.error(
      { userId, orgId, roleKeys },
      "ensureSandboxUserRoles: refused a role outside the sandbox allowlist",
    );
    return false;
  }
  const projectId = sandboxProjectId();
  if (!projectId) {
    logger.error(
      { userId, orgId },
      "ensureSandboxUserRoles: ZITADEL_PROJECT_ID / ZITADEL_AUDIENCE is not set",
    );
    return false;
  }
  let tenant: { isSandbox: boolean } | undefined;
  try {
    [tenant] = await db
      .select({ isSandbox: tenants.isSandbox })
      .from(tenants)
      .where(eq(tenants.zitadelOrgId, orgId))
      .limit(1);
  } catch (err) {
    logger.error(
      { err, userId, orgId },
      "ensureSandboxUserRoles: could not read the tenant; nothing was granted",
    );
    return false;
  }
  if (tenant?.isSandbox !== true) {
    logger.error(
      { userId, orgId },
      "ensureSandboxUserRoles: the organisation does not belong to a sandbox tenant; nothing was granted",
    );
    return false;
  }
  const token = await getProvisioningAccessToken();
  if (!token) return false;
  const postTo = (
    path: string,
    payload: unknown,
  ): Promise<{ status: number; text: string }> =>
    httpPost(
      `${internalBase()}${path}`,
      issuerHost(),
      { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      JSON.stringify(payload),
    );
  const post = (
    method: string,
    payload: unknown,
  ): Promise<{ status: number; text: string }> =>
    postTo(`/zitadel.authorization.v2.AuthorizationService/${method}`, payload);
  // The project id comes from the environment and is left out of the log (CodeQL: clear-text logging of env data).
  const logContext = { userId, orgId };
  try {
    // Zitadel will create an authorization for a user of another organisation, so check whose user this is.
    const found = await postTo("/zitadel.user.v2.UserService/GetUserByID", {
      userId,
    });
    const owner =
      found.status >= 200 && found.status < 300
        ? UserOwnerSchema.safeParse(JSON.parse(found.text))
        : null;
    const resourceOwner = owner?.success
      ? (owner.data.user?.details?.resourceOwner ??
        owner.data.details?.resourceOwner)
      : undefined;
    if (resourceOwner !== orgId) {
      logger.error(
        { status: found.status, ...logContext },
        "ensureSandboxUserRoles: the user is not in this organisation (or could not be read); nothing was granted",
      );
      return false;
    }
    const created = await post("CreateAuthorization", {
      userId,
      projectId,
      organizationId: orgId,
      roleKeys,
    });
    if (created.status >= 200 && created.status < 300) return true;
    if (!isConflictResponse(created.status, created.text)) {
      logger.error(
        { status: created.status, ...logContext },
        "ensureSandboxUserRoles: Zitadel authorization failed",
      );
      return false;
    }

    const listed = await post("ListAuthorizations", {
      // Filters are ANDed. `organizationId` is the organisation holding the grant.
      filters: [
        { inUserIds: { ids: [userId] } },
        { projectId: { id: projectId } },
        { organizationId: { id: orgId } },
      ],
    });
    if (listed.status < 200 || listed.status >= 300) {
      logger.error(
        { status: listed.status, ...logContext },
        "ensureSandboxUserRoles: could not read the existing authorization",
      );
      return false;
    }
    const parsed = ExistingAuthorizationsSchema.safeParse(
      JSON.parse(listed.text),
    );
    const existing = parsed.success
      ? parsed.data.authorizations.find(
          (a) => a.project?.id === projectId && a.organization?.id === orgId,
        )
      : undefined;
    if (!existing) {
      logger.error(
        logContext,
        "ensureSandboxUserRoles: Zitadel reports an authorization but none matches this project and org",
      );
      return false;
    }
    const held = existing.roles.map((r) => r.key);
    const missing = roleKeys.filter((r) => !held.includes(r));
    if (missing.length === 0) return true;
    const updated = await post("UpdateAuthorization", {
      id: existing.id,
      roleKeys: [...held, ...missing],
    });
    if (updated.status < 200 || updated.status >= 300) {
      logger.error(
        { status: updated.status, ...logContext },
        "ensureSandboxUserRoles: could not add the role to the existing authorization",
      );
      return false;
    }
    return true;
  } catch (err) {
    logger.error(
      { err, ...logContext },
      "ensureSandboxUserRoles: request failed",
    );
    return false;
  }
}

// ── Org-chart metadata ───────────────────────────────────────────────────────

/**
 * Writes the org-directory metadata keys (manager_id / department / title) onto a user, so the
 * org chart built from Zitadel metadata has real data for a freshly seeded sandbox. Only the
 * keys in `ORG_METADATA_KEYS` are touched: a non-empty string is written, an explicit null removes
 * the key (so a re-seed can clear a stale manager), and undefined or empty is left alone. Zitadel v2
 * UserService.SetUserMetadata takes base64-encoded values, matching what the reader decodes.
 */
export async function setUserOrgMetadata(
  userId: string,
  metadata: Partial<OrgMetadata>,
): Promise<boolean> {
  const pairs: [string, string | null | undefined][] = [
    ["manager_id", metadata.managerId],
    ["department", metadata.department],
    ["title", metadata.title],
  ];
  // A string writes the key, an explicit null removes it (so a re-seed can clear a stale
  // manager), and undefined or an empty string leaves it alone.
  const entries = pairs
    .filter((p): p is [string, string] => !!p[1])
    .map(([key, value]) => ({
      key,
      value: Buffer.from(value, "utf8").toString("base64"),
    }));
  const keysToClear = pairs.filter((p) => p[1] === null).map(([key]) => key);
  if (entries.length === 0 && keysToClear.length === 0) return true;
  let ok = true;
  if (entries.length > 0) {
    ok = await provisioningPost(
      "/zitadel.user.v2.UserService/SetUserMetadata",
      { userId, metadata: entries },
      { userId },
      "setUserOrgMetadata: Zitadel set metadata failed",
    );
  }
  if (keysToClear.length > 0) {
    // A key that was never set is already clear, so a 404 is success.
    const cleared = await provisioningPost(
      "/zitadel.user.v2.UserService/DeleteUserMetadata",
      { userId, keys: keysToClear },
      { userId },
      "setUserOrgMetadata: Zitadel delete metadata failed",
      [404],
    );
    ok = ok && cleared;
  }
  // getOrgMetadataForUser caches a user's metadata for CACHE_TTL_MS; drop it so a read right
  // after this write (the org sync that follows a re-seed) sees the new values, not the old.
  _orgMetadataCache.delete(userId);
  return ok;
}

// ── List project roles ────────────────────────────────────────────────────────

export async function listProjectRoles(): Promise<string[]> {
  const now = Date.now();
  if (_cachedRoles && now < _rolesExpiresAt) return _cachedRoles;

  const token = await getAccessToken();
  if (!token) return [];

  const projectId = env.ZITADEL_PROJECT_ID ?? env.ZITADEL_AUDIENCE;
  if (!projectId) return [];

  try {
    const url = `${internalBase()}/management/v1/projects/${projectId}/roles/_search`;
    const result = await httpPost(
      url,
      issuerHost(),
      {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      JSON.stringify({ limit: 200 }),
    );

    if (result.status < 200 || result.status >= 300) {
      // Never log the raw response body -- see comment in getAccessToken.
      logger.error({ status: result.status }, "Zitadel list roles failed");
      return [];
    }

    const data = JSON.parse(result.text) as { result?: ZitadelRole[] };
    const roles = (data.result ?? []).map((r) => r.key);
    _cachedRoles = roles;
    _rolesExpiresAt = now + CACHE_TTL_MS;
    return roles;
  } catch (err) {
    logger.error({ err }, "Failed to list Zitadel project roles");
    return [];
  }
}

// ── List org users ────────────────────────────────────────────────────────────

// orgId is required (not optional) — callers must guard at the call site
// (`orgId ? listOrgUsers(orgId) : Promise.resolve([])`) rather than this
// function silently falling through to an unfiltered instance-wide query on a
// missing orgId. Also guards against a shared cache entry across tenants (see
// security review — listOrgUsers previously had a "_default_" fallback cache
// key that any org with a missing orgId shared).
export async function listOrgUsers(orgId: string): Promise<OrgUser[]> {
  // Runtime guard alongside the compile-time non-optional type — a caller
  // that bypasses TypeScript (e.g. an untyped/JS call site) must still fail
  // closed here rather than falling through to a cache lookup keyed on
  // undefined/"" and an unrelated getAccessToken failure path.
  if (!orgId) {
    logger.warn(
      {},
      "listOrgUsers called without an orgId — refusing to fall through to an unfiltered query",
    );
    return [];
  }

  const cacheKey = orgId;
  const now = Date.now();
  const cached = _usersCache.get(cacheKey);
  // Return settled cache entry if still fresh
  if (cached && !(cached instanceof Promise) && now < cached.expiresAt)
    return cached.users;
  // Return in-flight promise if another caller already started the fetch
  if (cached instanceof Promise) return cached;

  const pending = _fetchOrgUsers(orgId, now, cacheKey);
  _usersCache.set(cacheKey, pending);
  // A successful fetch replaces this entry with a timed one. Any other outcome (no token, a
  // non-2xx answer such as a 429) must not leave the empty result cached forever.
  void pending.finally(() => {
    if (_usersCache.get(cacheKey) === pending) _usersCache.delete(cacheKey);
  });
  return pending;
}

async function _fetchOrgUsers(
  orgId: string,
  now: number,
  cacheKey: string,
): Promise<OrgUser[]> {
  const token = await getAccessToken();
  if (!token) {
    logger.warn(
      { orgId },
      "listOrgUsers: no service account token — check ZITADEL_SERVICE_ACCOUNT_KEY",
    );
    return [];
  }

  try {
    // Use v2 UserService endpoint (gRPC-gateway) — returns active human users in the org
    const url = `${internalBase()}/zitadel.user.v2.UserService/ListUsers`;
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    };

    const PAGE_LIMIT = 500;
    // Bounds the loop (10,000 members); a larger org is logged as truncated rather than looped on.
    const MAX_PAGES = 20;

    interface ZitadelUser {
      userId: string;
      username?: string;
      preferredLoginName?: string;
      loginNames?: string[];
      state?: string;
      human?: {
        profile?: {
          displayName?: string;
          givenName?: string;
          familyName?: string;
        };
        email?: { email?: string; isVerified?: boolean };
        phone?: { phone?: string };
      };
    }

    const rawUsers: ZitadelUser[] = [];
    let totalResult = 0;
    for (let page = 0; page < MAX_PAGES; page++) {
      const payload: Record<string, unknown> = {
        query: {
          offset: String(page * PAGE_LIMIT),
          limit: PAGE_LIMIT,
          asc: true,
        },
        queries: [{ organizationIdQuery: { organizationId: orgId } }],
      };
      const result = await httpPost(
        url,
        issuerHost(),
        headers,
        JSON.stringify(payload),
      );

      if (result.status < 200 || result.status >= 300) {
        // Never log the raw response body -- see comment in getAccessToken.
        logger.warn({ status: result.status }, "Zitadel list users failed");
        return [];
      }

      // JSON.parse returns any; the fields read below are all optional-chained.
      const data = JSON.parse(result.text) as {
        result?: ZitadelUser[];
        details?: { totalResult?: string };
      };
      const pageUsers = data.result ?? [];
      rawUsers.push(...pageUsers);
      totalResult = parseInt(data.details?.totalResult ?? "0", 10);
      if (pageUsers.length < PAGE_LIMIT || rawUsers.length >= totalResult) {
        break;
      }
    }
    if (totalResult > rawUsers.length) {
      logger.warn(
        { orgId, totalResult, fetched: rawUsers.length },
        "listOrgUsers: result truncated — org larger than the page cap",
      );
    }
    const users: OrgUser[] = rawUsers
      .filter((u) => u.human !== undefined && u.state === "USER_STATE_ACTIVE")
      .map((u) => {
        const profile = u.human?.profile ?? {};
        const nameParts = [profile.givenName, profile.familyName].filter(
          (s): s is string => typeof s === "string" && s.length > 0,
        );
        const fullName = nameParts.length > 0 ? nameParts.join(" ") : undefined;
        const displayName =
          profile.displayName ?? fullName ?? u.preferredLoginName ?? u.userId;
        const loginName = u.preferredLoginName ?? u.loginNames?.[0] ?? u.userId;
        return {
          userId: u.userId,
          email: u.human?.email?.email ?? "",
          emailVerified: u.human?.email?.isVerified === true,
          displayName,
          loginName,
          phone: u.human?.phone?.phone,
        };
      })
      .sort((a, b) => a.displayName.localeCompare(b.displayName));

    _usersCache.set(orgId, { users, expiresAt: now + CACHE_TTL_MS });
    return users;
  } catch (err) {
    logger.error({ err }, "Failed to list Zitadel org users");
    // Evict so the next caller retries rather than getting a rejected/hung promise.
    _usersCache.delete(cacheKey);
    return [];
  }
}

// ── List each org user's project role grants ────────────────────────────────
//
// Used to (a) filter the org-wide user list down to a single role (e.g. "user")
// for surfaces that must never expose agents/admins — the users page and the
// @mention picker — and (b) render each user's role(s) in the users page's
// Roles column. Queries Zitadel's user-grant search rather than trusting the
// caller's own JWT roles claim, since this lists *other* users' roles.

const _userRolesCache = new Map<
  string,
  | { rolesByUserId: Map<string, string[]>; expiresAt: number }
  | Promise<UserRoleList>
>();

export interface UserRoleList {
  rolesByUserId: Map<string, string[]>;
  /** False when Zitadel could not be read, or a grant may be missing from the list. */
  complete: boolean;
}

/**
 * The roles of every user of the org who holds a project role. Check `complete` before
 * treating a user who is not listed as someone without a role.
 */
export async function readUserRoles(orgId: string): Promise<UserRoleList> {
  if (!orgId) return { rolesByUserId: new Map(), complete: false };

  const now = Date.now();
  const cached = _userRolesCache.get(orgId);
  if (cached instanceof Promise) return cached;
  if (cached && now < cached.expiresAt)
    return { rolesByUserId: cached.rolesByUserId, complete: true };

  const pending = _fetchUserRoles(orgId, now);
  _userRolesCache.set(orgId, pending);
  // A complete list replaces this entry with a timed one. Anything else must not stay cached.
  void pending.finally(() => {
    if (_userRolesCache.get(orgId) === pending) _userRolesCache.delete(orgId);
  });
  return pending;
}

export async function listUserRolesByUserId(
  orgId: string,
): Promise<Map<string, string[]>> {
  return (await readUserRoles(orgId)).rolesByUserId;
}

export async function listUserIdsWithRole(
  orgId: string,
  roleKey: string,
): Promise<Set<string>> {
  const rolesByUserId = await listUserRolesByUserId(orgId);
  const userIds = new Set<string>();
  for (const [userId, roles] of rolesByUserId) {
    if (roles.includes(roleKey)) userIds.add(userId);
  }
  return userIds;
}

async function _fetchUserRoles(
  orgId: string,
  now: number,
): Promise<UserRoleList> {
  const rolesByUserId = new Map<string, string[]>();
  // What was read so far: nothing, or the pages before the one that failed.
  const incomplete = { rolesByUserId, complete: false };
  const token = await getAccessToken();
  if (!token) {
    logger.warn(
      { orgId },
      "listUserRolesByUserId: no service account token — check ZITADEL_SERVICE_ACCOUNT_KEY",
    );
    return incomplete;
  }

  const projectId = env.ZITADEL_PROJECT_ID ?? env.ZITADEL_AUDIENCE;
  if (!projectId) return incomplete;

  try {
    const url = `${internalBase()}/management/v1/users/grants/_search`;
    const PAGE_LIMIT = 1000;
    // Only bounds the loop (100,000 grants).
    const MAX_PAGES = 100;

    const grantIds = new Set<string>();
    let fetched = 0;
    let totalResult = 0;
    let pages = 0;
    let changed = false;
    while (pages < MAX_PAGES) {
      const result = await httpPost(
        url,
        issuerHost(),
        {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          // The v1 management API searches the caller's own org unless told otherwise. Without
          // this, a sandbox org's user grants were never found (only the main org's), so every
          // sandbox user looked role-less and the Users page came back empty.
          "x-zitadel-orgid": orgId,
        },
        JSON.stringify({
          query: { offset: String(fetched), limit: PAGE_LIMIT, asc: true },
          queries: [{ projectIdQuery: { projectId } }],
        }),
      );

      if (result.status < 200 || result.status >= 300) {
        logger.error(
          { status: result.status },
          "listUserRolesByUserId: Zitadel grants search failed",
        );
        return incomplete;
      }

      // JSON.parse returns any; the fields read below are all optional-chained.
      const data = JSON.parse(result.text) as {
        result?: Array<{ id: string; userId: string; roleKeys?: string[] }>;
        details?: { totalResult?: string };
      };
      const grants = data.result ?? [];
      const total = parseInt(data.details?.totalResult ?? "0", 10);
      if (pages > 0 && total !== totalResult) changed = true;
      totalResult = total;
      pages += 1;
      fetched += grants.length;
      for (const grant of grants) {
        grantIds.add(grant.id);
        const existing = rolesByUserId.get(grant.userId) ?? [];
        rolesByUserId.set(
          grant.userId,
          Array.from(new Set([...existing, ...(grant.roleKeys ?? [])])),
        );
      }
      if (grants.length === 0 || fetched >= totalResult) break;
    }

    // Zitadel does not sort this search and it has no option to (the v2 authorization search
    // has), so pages can overlap and leave a grant out. Fewer different grants than the total,
    // or a total that moved, shows it.
    const complete =
      pages === 1
        ? fetched >= totalResult
        : !changed && grantIds.size >= totalResult;
    if (!complete) {
      logger.warn(
        { orgId, totalResult, fetched: grantIds.size },
        "listUserRolesByUserId: list is incomplete, not cached",
      );
      return incomplete;
    }
    _userRolesCache.set(orgId, {
      rolesByUserId,
      expiresAt: now + CACHE_TTL_MS,
    });
    return { rolesByUserId, complete: true };
  } catch (err) {
    logger.error({ err }, "Failed to list Zitadel user grants");
    return incomplete;
  }
}

// ── Get single user by ID ─────────────────────────────────────────────────────

const FRESH_FALLBACK_MAX_AGE_MS = 60 * 60 * 1000;

const _userByIdCache = new Map<
  string,
  { user: OrgUser | null; expiresAt: number }
>();

/**
 * One Zitadel user, cached for CACHE_TTL_MS. `fresh: true` skips the cache read (still
 * refreshing it) -- for outbound email, where a changed address must be used right away rather
 * than up to five minutes later. If that fresh lookup can't reach Zitadel (no token, network
 * error, 5xx), a cached value no older than FRESH_FALLBACK_MAX_AGE_MS is returned instead, so a
 * blip never loses a recipient. A 4xx other than 429 is an answer, not an outage: a deleted user must not be
 * resurrected from the cache and emailed at their old address.
 */
export async function getUserById(
  userId: string,
  options: { fresh?: boolean } = {},
): Promise<OrgUser | null> {
  const now = Date.now();
  const cached = _userByIdCache.get(userId);
  if (!options.fresh && cached && now < cached.expiresAt) return cached.user;
  // Only used when the lookup itself failed (no token, 429, 5xx, network/parse error).
  const cachedAt = cached ? cached.expiresAt - CACHE_TTL_MS : 0;
  const fallback =
    options.fresh && cached && now - cachedAt <= FRESH_FALLBACK_MAX_AGE_MS
      ? cached.user
      : null;

  const token = await getAccessToken();
  if (!token) return fallback;

  try {
    const url = `${internalBase()}/zitadel.user.v2.UserService/GetUserByID`;
    const result = await httpPost(
      url,
      issuerHost(),
      { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      JSON.stringify({ userId }),
    );

    // 429 is transient like a 5xx: keep serving the cached profile rather than treating the
    // user as not found.
    if (result.status >= 500 || result.status === 429) return fallback;
    if (result.status < 200 || result.status >= 300) {
      if (options.fresh) _userByIdCache.delete(userId);
      return null;
    }

    interface ZitadelGetUserResponse {
      user?: {
        userId: string;
        preferredLoginName?: string;
        loginNames?: string[];
        human?: {
          profile?: {
            displayName?: string;
            givenName?: string;
            familyName?: string;
          };
          email?: { email?: string; isVerified?: boolean };
          phone?: { phone?: string };
        };
      };
    }

    const data = JSON.parse(result.text) as ZitadelGetUserResponse;
    const u = data.user;
    if (!u) {
      _userByIdCache.set(userId, { user: null, expiresAt: now + CACHE_TTL_MS });
      return null;
    }

    const profile = u.human?.profile ?? {};
    const nameParts = [profile.givenName, profile.familyName].filter(
      (s): s is string => typeof s === "string" && s.length > 0,
    );
    const fullName = nameParts.length > 0 ? nameParts.join(" ") : undefined;
    const displayName =
      profile.displayName ?? fullName ?? u.preferredLoginName ?? u.userId;
    const loginName = u.preferredLoginName ?? u.loginNames?.[0] ?? u.userId;
    const orgUser: OrgUser = {
      userId: u.userId,
      email: u.human?.email?.email ?? "",
      displayName,
      loginName,
      phone: u.human?.phone?.phone,
    };
    _userByIdCache.set(userId, {
      user: orgUser,
      expiresAt: now + CACHE_TTL_MS,
    });
    return orgUser;
  } catch {
    return fallback;
  }
}

export type UserStateRead =
  /** `state` is Zitadel's user state, e.g. "USER_STATE_ACTIVE"; null when the user does not exist. */
  | { complete: true; state: string | null }
  /** Zitadel could not be read, so the state is unknown. */
  | { complete: false };

/**
 * A user's current Zitadel state, read live (never cached). Unlike getUserById, it tells "the
 * user does not exist" apart from "Zitadel could not answer", so a caller can fail closed on
 * the second.
 */
export async function readUserState(userId: string): Promise<UserStateRead> {
  if (!userId) return { complete: false };
  const token = await getAccessToken();
  if (!token) return { complete: false };
  try {
    const result = await httpPost(
      `${internalBase()}/zitadel.user.v2.UserService/GetUserByID`,
      issuerHost(),
      { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      JSON.stringify({ userId }),
    );
    if (result.status === 404) return { complete: true, state: null };
    if (result.status < 200 || result.status >= 300) {
      logger.warn({ status: result.status }, "Zitadel get user state failed");
      return { complete: false };
    }
    // JSON.parse returns any; the one field read is checked for its type below.
    const data = JSON.parse(result.text) as {
      user?: { state?: unknown };
    };
    if (!data.user) return { complete: true, state: null };
    if (typeof data.user.state !== "string") return { complete: false };
    return { complete: true, state: data.user.state };
  } catch (err) {
    logger.warn(
      { error: err instanceof Error ? err.message : String(err) },
      "Zitadel get user state failed",
    );
    return { complete: false };
  }
}

// ── Get org-directory metadata (manager_id / department) for a user ────────────
//
// docs/specs/org-directory.md T2 -- read-only primitive the org-directory importer
// (packages/org-directory) calls once per user during a sync. Deliberately separate
// from getUserById's identity fields: metadata is a distinct Zitadel API surface
// (user.v2.UserService/ListUserMetadata) and callers that don't care about org-directory
// shouldn't pay for an extra request.

const _orgMetadataCache = new Map<
  string,
  { data: OrgMetadata; expiresAt: number } | Promise<OrgMetadata>
>();

/**
 * Fetches manager, department, and title metadata for a Zitadel user.
 *
 * @param userId - Zitadel user ID to look up
 * @param tenantId - Optional tenant ID to enrich structured error and warning logs (#724).
 *
 * Cached in-memory per user for CACHE_TTL_MS (5 min). On token or network failure,
 * the cache entry is immediately evicted and safe empty metadata is returned.
 */
export async function getOrgMetadataForUser(
  userId: string,
  tenantId?: string,
): Promise<OrgMetadata> {
  const now = Date.now();
  const cached = _orgMetadataCache.get(userId);
  if (cached && !(cached instanceof Promise) && now < cached.expiresAt)
    return cached.data;
  if (cached instanceof Promise) return cached;

  const pending = _fetchOrgMetadataForUser(userId, tenantId);
  _orgMetadataCache.set(userId, pending);
  return pending;
}

async function _fetchOrgMetadataForUser(
  userId: string,
  tenantId?: string,
): Promise<OrgMetadata> {
  const empty: OrgMetadata = { managerId: null, department: null, title: null };
  const token = await getAccessToken();
  if (!token) {
    logger.warn(
      { userId, ...(tenantId ? { tenantId } : {}) },
      "getOrgMetadataForUser: no service account token — check ZITADEL_SERVICE_ACCOUNT_KEY",
    );
    // Evict rather than leaving the resolved (empty) promise cached — otherwise a
    // transient missing token permanently poisons this user's lookups until an
    // unrelated invalidateUserCache() call, since a resolved Promise still reads
    // as "cached" to callers.
    _orgMetadataCache.delete(userId);
    return empty;
  }

  try {
    const url = `${internalBase()}/zitadel.user.v2.UserService/ListUserMetadata`;
    const result = await httpPost(
      url,
      issuerHost(),
      { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      JSON.stringify({ userId }),
    );

    if (result.status < 200 || result.status >= 300) {
      // Never log the raw response body -- see comment in getAccessToken.
      logger.warn(
        { status: result.status, userId, ...(tenantId ? { tenantId } : {}) },
        "getOrgMetadataForUser: Zitadel list metadata failed",
      );
      _orgMetadataCache.delete(userId);
      return empty;
    }

    const data = JSON.parse(result.text) as {
      metadata?: ZitadelMetadataEntry[];
    };
    const orgMetadata = parseOrgMetadataEntries(data.metadata ?? []);
    // TTL measured from completion, not from `now` captured before the round-trip --
    // otherwise request latency silently shrinks the effective cache lifetime.
    _orgMetadataCache.set(userId, {
      data: orgMetadata,
      expiresAt: Date.now() + CACHE_TTL_MS,
    });
    return orgMetadata;
  } catch (err) {
    logger.error(
      { err, userId, ...(tenantId ? { tenantId } : {}) },
      "Failed to fetch Zitadel user org metadata",
    );
    _orgMetadataCache.delete(userId);
    return empty;
  }
}

/**
 * Deletes a Zitadel user. True when the user is gone afterwards: deleted now, or already absent
 * (404), so a repeated erasure does not report a failure for a login removed earlier.
 */
export async function deleteUser(userId: string): Promise<boolean> {
  const token = await getAccessToken();
  if (!token) return false;

  try {
    const url = `${internalBase()}/zitadel.user.v2.UserService/DeleteUser`;
    const result = await httpPost(
      url,
      issuerHost(),
      { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      JSON.stringify({ userId }),
    );
    if (result.status === 404) return true;
    return result.status >= 200 && result.status < 300;
  } catch (err) {
    logger.error({ err, userId }, "Failed to delete Zitadel user");
    return false;
  }
}

// ── Cache invalidation ────────────────────────────────────────────────────────

export function invalidateUserCache(): void {
  _usersCache.clear();
  _userByIdCache.clear();
  _userRolesCache.clear();
  _orgMetadataCache.clear();
}

// ── Machine keys (expiry check) ───────────────────────────────────────────────

export interface MachineKeyInfo {
  id: string;
  /** null when Zitadel reports no expiration date for the key. */
  expirationDate: Date | null;
}

export type ListMachineKeysResult =
  | { ok: true; keys: MachineKeyInfo[] }
  | {
      ok: false;
      reason:
        | "no_token"
        | "forbidden"
        | "http_error"
        | "bad_response"
        | "network_error";
    };

const ListKeysResponseSchema = z.object({
  result: z
    .array(
      z.object({
        id: z.string(),
        expirationDate: z.string().optional(),
      }),
    )
    .optional(),
});

/**
 * The keys Zitadel holds for one machine user, with their expiry (UserService ListKeys, Zitadel
 * v4: POST /zitadel.user.v2.UserService/ListKeys, permission user.read). Read-only, through
 * the general management credential. Filtered by user only; callers match their key id
 * themselves. Never returns or logs key material -- Zitadel's answer carries none.
 */
export async function listMachineKeys(
  userId: string,
): Promise<ListMachineKeysResult> {
  const token = await getAccessToken();
  if (!token) return { ok: false, reason: "no_token" };

  try {
    const result = await httpPost(
      `${internalBase()}/zitadel.user.v2.UserService/ListKeys`,
      issuerHost(),
      { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      JSON.stringify({
        pagination: { limit: 100 },
        filters: [{ userIdFilter: { id: userId } }],
      }),
    );
    if (result.status === 401 || result.status === 403) {
      return { ok: false, reason: "forbidden" };
    }
    if (result.status < 200 || result.status >= 300) {
      logger.warn(
        { status: result.status },
        "listMachineKeys: Zitadel refused",
      );
      return { ok: false, reason: "http_error" };
    }
    const parsed = ListKeysResponseSchema.safeParse(JSON.parse(result.text));
    if (!parsed.success) return { ok: false, reason: "bad_response" };
    const keys: MachineKeyInfo[] = [];
    for (const k of parsed.data.result ?? []) {
      const exp = k.expirationDate ? new Date(k.expirationDate) : null;
      // A date we can't read is not "no expiry": report the lookup as failed instead.
      if (exp && Number.isNaN(exp.getTime())) {
        return { ok: false, reason: "bad_response" };
      }
      keys.push({ id: k.id, expirationDate: exp });
    }
    return { ok: true, keys };
  } catch (err) {
    logger.warn(
      { error: err instanceof Error ? err.name : "unknown" },
      "listMachineKeys: request failed",
    );
    return { ok: false, reason: "network_error" };
  }
}
