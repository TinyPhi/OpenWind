import { describe, it, expect, vi } from "vitest";

vi.mock("@platform/config", () => ({
  env: {
    NODE_ENV: "test",
    IDENTITY_PROVIDER: "zitadel",
    ZITADEL_ISSUER: "https://zitadel.example.com",
    ZITADEL_AUDIENCE: "platform-api",
    JWT_MAX_TOKEN_AGE_SECONDS: 900,
  },
}));
vi.mock("@platform/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("@platform/db", () => ({}));

const { getIdentityProvider, missingForErasure, zitadelAdapter } =
  await import("./index.js");

describe("getIdentityProvider", () => {
  it("returns the Zitadel adapter when the setting names zitadel", () => {
    expect(getIdentityProvider()).toBe(zitadelAdapter);
    expect(getIdentityProvider().id).toBe("zitadel");
  });

  it("returns an adapter that may serve a tenant with personal data", () => {
    expect(missingForErasure(getIdentityProvider())).toEqual([]);
  });
});
