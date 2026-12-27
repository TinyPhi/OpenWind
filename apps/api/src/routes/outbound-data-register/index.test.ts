import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";
import type { AuthContext } from "@platform/auth";
import type * as RegisterService from "../../services/outbound-data-register.js";
import { handleError } from "../../middleware/error-handler.js";

let currentAuth: AuthContext = {
  userId: "user-admin-1",
  tenantId: "11111111-1111-4111-8111-111111111111",
  roles: ["admin"],
  email: "admin@example.com",
  displayName: "Admin",
};

const mockListEntries = vi.fn();
const mockGetWithChain = vi.fn();
const mockListNotices = vi.fn();
const mockIncludeNotice = vi.fn();
const mockUpdateDetails = vi.fn();
const mockWriteAuditEntry = vi.fn();

vi.mock("@platform/auth", () => ({
  requireAuth:
    () =>
    async (
      c: { set: (k: string, v: unknown) => void },
      next: () => Promise<void>,
    ) => {
      c.set("auth", currentAuth);
      await next();
    },
  requireRole:
    (role: string) =>
    async (
      c: {
        get: (k: string) => AuthContext;
        json: (b: unknown, s: number) => Response;
      },
      next: () => Promise<void>,
    ) => {
      const auth = c.get("auth");
      if (!auth.roles.includes(role)) {
        return c.json({ error: "FORBIDDEN" }, 403);
      }
      await next();
    },
}));

vi.mock("@platform/db", () => ({
  db: {},
  withTenantContext: (
    _tenantId: string,
    fn: (tx: unknown) => Promise<unknown>,
  ) => fn({}),
  isOpenSourceRefViolation: () => false,
}));

vi.mock("@platform/audit", () => ({
  writeAuditEntry: (...args: unknown[]) => mockWriteAuditEntry(...args),
}));

vi.mock("../../services/outbound-data-register.js", async () => {
  const actual = await vi.importActual<typeof RegisterService>(
    "../../services/outbound-data-register.js",
  );
  return {
    ...actual,
    listRegisterEntries: (...args: unknown[]) => mockListEntries(...args),
    getRegisterEntryWithChain: (...args: unknown[]) =>
      mockGetWithChain(...args),
    listRegisterNotices: (...args: unknown[]) => mockListNotices(...args),
    includeRegisterNotice: (...args: unknown[]) => mockIncludeNotice(...args),
    updateRegisterEntryDetails: (...args: unknown[]) =>
      mockUpdateDetails(...args),
  };
});

import { outboundDataRegisterRouter } from "./index.js";

function makeApp() {
  const app = new Hono();
  app.onError(handleError);
  app.route("/outbound-data-register", outboundDataRegisterRouter);
  return app;
}

describe("outbound-data-register routes (RG6 / Q-6 / R5 / R6)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentAuth = {
      userId: "user-admin-1",
      tenantId: "11111111-1111-4111-8111-111111111111",
      roles: ["admin"],
      email: "admin@example.com",
      displayName: "Admin",
    };
  });

  it("refuses non-admin users, API keys with admin role, and service keys with 403", async () => {
    const app = makeApp();

    currentAuth = { ...currentAuth, roles: ["agent"] };
    expect((await app.request("/outbound-data-register")).status).toBe(403);

    currentAuth = { ...currentAuth, userId: "apikey:abc", roles: ["admin"] };
    expect((await app.request("/outbound-data-register")).status).toBe(403);
    expect(
      (await app.request("/outbound-data-register/export?format=csv")).status,
    ).toBe(403);

    currentAuth = { ...currentAuth, userId: "service:svc-1", roles: ["admin"] };
    expect((await app.request("/outbound-data-register/notices")).status).toBe(
      403,
    );
  });

  it("exports CSV with BOM, formula neutralisation, and export.requested audit", async () => {
    mockListEntries.mockResolvedValueOnce([
      {
        id: "22222222-2222-4222-8222-222222222222",
        tenantId: currentAuth.tenantId,
        flowKind: "connector",
        flowId: "33333333-3333-4333-8333-333333333333",
        connectorInstallationId: null,
        registeredServiceId: null,
        recipientName: "=FORMULA()",
        recipientHosts: ["example.com"],
        categories: ["free_text_note"],
        dataSubjects: ["Tenant users"],
        purpose: "Writing status notes back to the source system",
        receiverKeepsCopy: true,
        legalBasis: null,
        legalBasisNote: null,
        transferCountry: null,
        transferSafeguard: null,
        adminNote: null,
        status: "active",
        supersedesId: null,
        createdBy: "[REDACTED]",
        createdByKind: "user",
        createdAt: new Date("2026-12-26T00:00:00.000Z"),
        retiredBy: null,
        retiredByKind: null,
        retiredAt: null,
        retireReason: null,
      },
    ]);

    const app = makeApp();
    const res = await app.request(
      "/outbound-data-register/export?format=csv&status=all",
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("text/csv; charset=utf-8");
    const rawBytes = new Uint8Array(await res.arrayBuffer());
    expect(Array.from(rawBytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
    const body = new TextDecoder("utf-8", { ignoreBOM: true }).decode(rawBytes);
    expect(body).toContain("'=FORMULA()");
    expect(body).toContain("erased user");
    expect(mockWriteAuditEntry).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: "export.requested",
        resourceType: "outbound_data_register",
        metadata: { format: "csv", status: "all", rowCount: 1 },
      }),
    );
  });

  it("returns 404 when reading a missing or cross-tenant entry id", async () => {
    mockGetWithChain.mockResolvedValueOnce(null);
    const app = makeApp();
    const res = await app.request(
      "/outbound-data-register/44444444-4444-4444-8444-444444444444",
    );
    expect(res.status).toBe(404);
  });

  it("validates details body length limits and writes new version", async () => {
    const app = makeApp();
    const bad = await app.request(
      "/outbound-data-register/44444444-4444-4444-8444-444444444444/details",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ adminNote: "x".repeat(1001) }),
      },
    );
    expect(bad.status).toBe(400);

    mockUpdateDetails.mockResolvedValueOnce({
      entry: { id: "55555555-5555-4555-8555-555555555555" },
      retired: null,
    });
    const ok = await app.request(
      "/outbound-data-register/44444444-4444-4444-8444-444444444444/details",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          legalBasis: "legitimate_interests",
          transferCountry: "IN",
          adminNote: "Approved by DPO",
        }),
      },
    );
    expect(ok.status).toBe(201);
  });
});
