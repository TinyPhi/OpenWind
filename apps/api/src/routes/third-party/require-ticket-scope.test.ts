import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";
import type { AuthContext, ActingPersonContext } from "@platform/auth";

const mockEnforceKeyPersonRateLimit = vi.fn();
vi.mock("../../lib/rate-limit-tiers.js", () => ({
  enforceKeyPersonRateLimit: (...args: unknown[]) =>
    mockEnforceKeyPersonRateLimit(...args),
}));

const mockRecordScopeDenial = vi.fn();
const mockRecordRequestVolume = vi.fn();
vi.mock("../../lib/misuse-alerts.js", () => ({
  recordScopeDenialAndMaybeAlert: (...args: unknown[]) =>
    mockRecordScopeDenial(...args),
  recordRequestVolumeAndMaybeAlert: (...args: unknown[]) =>
    mockRecordRequestVolume(...args),
}));

const { requireTicketScope } = await import("./require-ticket-scope.js");

function makeApp(auth: AuthContext, actingPerson: ActingPersonContext) {
  const app = new Hono<{
    Variables: { auth: AuthContext; actingPerson: ActingPersonContext };
  }>();
  app.get(
    "/tickets",
    async (c, next) => {
      c.set("auth", auth);
      c.set("actingPerson", actingPerson);
      await next();
    },
    requireTicketScope("read"),
    (c) => c.json({ ok: true }),
  );
  return app;
}

const API_KEY_AUTH: AuthContext = {
  userId: "apikey:11111111-1111-1111-1111-111111111111",
  tenantId: "tenant-abc",
  roles: ["entity:ticket:read"],
  email: "",
  displayName: "API Key 11111111",
  orgId: "org-ccc",
};

describe("requireTicketScope — service key rate limiting (#1473 PR 1)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockEnforceKeyPersonRateLimit.mockResolvedValue({
      allowed: true,
      remaining: 59,
      resetAt: 123456,
    });
  });

  it("enforces per-(key, person) rate limit for partner keys", async () => {
    const app = makeApp(API_KEY_AUTH, {
      userId: "person-1",
      email: "p@example.com",
      displayName: "Person One",
      orgId: "org-ccc",
    });
    const res = await app.request("/tickets");
    expect(res.status).toBe(200);
    expect(mockEnforceKeyPersonRateLimit).toHaveBeenCalledOnce();
    expect(res.headers.get("x-ratelimit-key-person-limit")).toBeTruthy();
  });

  it("skips per-(key, person) rate limit for service keys while still enforcing scopes", async () => {
    const app = makeApp(API_KEY_AUTH, {
      userId: "service:22222222-2222-4222-8222-222222222222",
      email: "",
      displayName: "Billing Sync Bot",
      orgId: "org-ccc",
      isService: true,
    });
    const res = await app.request("/tickets");
    expect(res.status).toBe(200);
    expect(mockEnforceKeyPersonRateLimit).not.toHaveBeenCalled();
    expect(res.headers.get("x-ratelimit-key-person-limit")).toBeNull();
    expect(mockRecordRequestVolume).toHaveBeenCalledOnce();
  });

  it("still rejects a service key missing the required ticket scope", async () => {
    const app = makeApp(
      { ...API_KEY_AUTH, roles: ["entity:ticket:create"] },
      {
        userId: "service:22222222-2222-4222-8222-222222222222",
        email: "",
        displayName: "Billing Sync Bot",
        orgId: "org-ccc",
        isService: true,
      },
    );
    const res = await app.request("/tickets");
    expect(res.status).toBe(403);
    expect(mockEnforceKeyPersonRateLimit).not.toHaveBeenCalled();
    expect(mockRecordScopeDenial).toHaveBeenCalledOnce();
  });

  // #1473 test list: the misuse alerts cover a service key. Both triggers
  // count under the key's application actor id, the same counter a partner
  // key uses, never under the service id or the acting person.
  it("counts a service key's scope denial under the key id, so the auth-failure alert covers it", async () => {
    const app = makeApp(
      { ...API_KEY_AUTH, roles: ["entity:ticket:create"] },
      {
        userId: "service:22222222-2222-4222-8222-222222222222",
        email: "",
        displayName: "Billing Sync Bot",
        orgId: "org-ccc",
        isService: true,
      },
    );
    const res = await app.request("/tickets");
    expect(res.status).toBe(403);
    expect(mockRecordScopeDenial).toHaveBeenCalledWith(
      "tenant-abc",
      "11111111-1111-1111-1111-111111111111",
    );
    expect(mockRecordRequestVolume).not.toHaveBeenCalled();
  });

  it("counts a service key's allowed request under the key id, so the volume alert covers it", async () => {
    const app = makeApp(API_KEY_AUTH, {
      userId: "service:22222222-2222-4222-8222-222222222222",
      email: "",
      displayName: "Billing Sync Bot",
      orgId: "org-ccc",
      isService: true,
    });
    const res = await app.request("/tickets");
    expect(res.status).toBe(200);
    expect(mockRecordRequestVolume).toHaveBeenCalledWith(
      "tenant-abc",
      "11111111-1111-1111-1111-111111111111",
    );
    expect(mockRecordScopeDenial).not.toHaveBeenCalled();
  });

  it("still enforces per-(key, person) rate limit when a partner IdP sub starts with 'service:'", async () => {
    const app = makeApp(API_KEY_AUTH, {
      userId: "service:spoofed",
      email: "spoof@example.com",
      displayName: "Spoofed Partner User",
      orgId: "org-ccc",
    });
    const res = await app.request("/tickets");
    expect(res.status).toBe(200);
    expect(mockEnforceKeyPersonRateLimit).toHaveBeenCalledOnce();
    expect(mockEnforceKeyPersonRateLimit).toHaveBeenCalledWith(
      "tenant-abc",
      "11111111-1111-1111-1111-111111111111",
      "service:spoofed",
    );
    expect(res.headers.get("x-ratelimit-key-person-limit")).toBeTruthy();
  });
});
