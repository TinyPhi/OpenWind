/**
 * The Zitadel adapter against the identity provider contract (ADR-032 Decision 3). Signatures are real:
 * tokens are signed with a throwaway key, and the provider's key set is replaced by that key's public half,
 * so an expired, mis-issued, mis-addressed, unsigned or wrongly signed token is rejected by the same
 * verification the platform runs. Only the network is replaced: the key set fetch and the introspection call.
 */
import { EventEmitter } from "node:events";
import { describe, it, vi } from "vitest";
import type * as Jose from "jose";
import type { JWK, KeyLike } from "jose";
import type { ContractHarness, TokenSpec } from "./contract-suite.js";

const keys = vi.hoisted(() => ({
  privateKey: undefined as unknown as KeyLike,
  wrongKey: undefined as unknown as KeyLike,
  localJwks: undefined as unknown,
}));
const revoked = vi.hoisted(() => new Set<string>());

const ISSUER = "https://zitadel.example.com";
const AUDIENCE = "platform-api";

vi.mock("@platform/config", () => ({
  env: {
    NODE_ENV: "test",
    IDENTITY_PROVIDER: "zitadel",
    ZITADEL_ISSUER: "https://zitadel.example.com",
    ZITADEL_AUDIENCE: "platform-api",
    JWT_MAX_TOKEN_AGE_SECONDS: 900,
    ZITADEL_INTROSPECTION_URL:
      "https://zitadel.example.com/oauth/v2/introspect",
    ZITADEL_INTROSPECTION_CLIENT_ID: "client-id",
    ZITADEL_INTROSPECTION_CLIENT_SECRET: "client-secret",
  },
}));

vi.mock("@platform/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("@platform/db", () => ({}));

vi.mock("jose", async (importOriginal) => {
  const actual = await importOriginal<typeof Jose>();
  const trusted = await actual.generateKeyPair("RS256");
  const untrusted = await actual.generateKeyPair("RS256");
  const jwk: JWK = {
    ...(await actual.exportJWK(trusted.publicKey)),
    kid: "trusted",
    alg: "RS256",
  };
  keys.privateKey = trusted.privateKey;
  keys.wrongKey = untrusted.privateKey;
  keys.localJwks = actual.createLocalJWKSet({ keys: [jwk] });
  return { ...actual, createRemoteJWKSet: () => keys.localJwks };
});

// The introspection call goes through node:https; answer it from the token itself, or "inactive" for a
// token the test revoked.
vi.mock("node:https", () => ({
  request: (
    _opts: unknown,
    callback: (res: EventEmitter & { statusCode: number }) => void,
  ) => {
    let body = "";
    const req = {
      setTimeout: () => req,
      on: () => req,
      destroy: () => undefined,
      write: (chunk: Buffer) => {
        body += chunk.toString();
      },
      end: () => {
        const token = new URLSearchParams(body).get("token") ?? "";
        const payload = JSON.parse(
          Buffer.from(token.split(".")[1] ?? "", "base64url").toString() ||
            "{}",
        ) as Record<string, unknown>;
        const answer = revoked.has(token)
          ? { active: false }
          : { active: true, ...payload };
        const res = Object.assign(new EventEmitter(), { statusCode: 200 });
        setTimeout(() => {
          callback(res);
          res.emit("data", Buffer.from(JSON.stringify(answer)));
          res.emit("end");
        }, 0);
      },
    };
    return req;
  },
}));
vi.mock("node:http", () => ({ request: vi.fn() }));

const { SignJWT, UnsecuredJWT } = await import("jose");
const { zitadelAdapter } = await import("./zitadel-adapter.js");
const { identityProviderContract } = await import("./contract-suite.js");
const ORG = "org-1";
const OTHER_ORG = "org-2";
const ORG_CLAIM = "urn:zitadel:iam:user:resourceowner:id";
const ROLES_CLAIM = "urn:zitadel:iam:org:project:roles";

function roleClaim(roles: string[]): Record<string, Record<string, string>> {
  return Object.fromEntries(
    roles.map((r) => [r, { [ORG]: "zitadel.example.com" }]),
  );
}

async function mint(spec: TokenSpec): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    [ORG_CLAIM]: spec.organisationId ?? ORG,
    [ROLES_CLAIM]: roleClaim(spec.roles ?? ["agent"]),
  };
  const expires = now + (spec.expiresInSeconds ?? 600);
  if (spec.signature === "unsigned") {
    return new UnsecuredJWT(claims)
      .setIssuer(spec.issuer ?? ISSUER)
      .setAudience(spec.audience ?? AUDIENCE)
      .setSubject(spec.subject ?? "user-1")
      .setIssuedAt(Math.min(now, expires - 1))
      .setExpirationTime(expires)
      .encode();
  }
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "RS256", kid: "trusted" })
    .setIssuer(spec.issuer ?? ISSUER)
    .setAudience(spec.audience ?? AUDIENCE)
    .setSubject(spec.subject ?? "user-1")
    .setIssuedAt(Math.min(now, expires - 1))
    .setExpirationTime(expires)
    .sign(spec.signature === "wrong-key" ? keys.wrongKey : keys.privateKey);
}

const harness: ContractHarness = {
  provider: zitadelAdapter,
  audience: AUDIENCE,
  organisationId: ORG,
  otherOrganisationId: OTHER_ORG,
  mint,
  revoke: (token) => {
    revoked.add(token);
  },
  claimShapes: ({ subject, organisationId, roles }) => ({
    primary: {
      sub: subject,
      [ORG_CLAIM]: organisationId,
      [ROLES_CLAIM]: roleClaim(roles),
    },
    partner: {
      sub: subject,
      org_id: organisationId,
      [ROLES_CLAIM]: roleClaim(roles),
    },
    partnerOrganisationClaim: "org_id",
  }),
};

describe("Zitadel adapter: identity provider contract", () => {
  for (const check of identityProviderContract(harness)) {
    it(check.name, check.run);
  }
});
