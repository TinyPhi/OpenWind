import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthContext } from "@platform/auth";
import { handleError } from "../../middleware/error-handler.js";
import { DataRegisterError } from "../../services/outbound-data-register/service.js";

const TENANT_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ENTRY_ID = "11111111-1111-4111-8111-111111111111";
const NOTICE_ID = "22222222-2222-4222-8222-222222222222";

let currentAuth: AuthContext = {
  userId: "user-admin-1",
  tenantId: TENANT_A,
  roles: ["admin"],
  email: "admin@example.com",
  displayName: "Admin User",
  authMethod: "jwt",
};

const listRegisterEntriesMock = vi.fn();
const getRegisterEntryWithChainMock = vi.fn();
const updateEntryDetailsMock = vi.fn();
const listOpenNoticesMock = vi.fn();
const includeNoticeCategoryMock = vi.fn();
const writeAuditEntryMock = vi.fn();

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
    (...roles: string[]) =>
    async (
      c: {
        get: (k: string) => AuthContext;
        json: (body: unknown, status: number) => Response;
      },
      next: () => Promise<void>,
    ) => {
      const auth = c.get("auth");
      if (!roles.some((r) => auth.roles.includes(r))) {
        return c.json(
          { error: "FORBIDDEN", message: "Insufficient permissions" },
          403,
        );
      }
      await next();
    },
}));

vi.mock("@platform/db", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("@platform/db");
  return {
    ...actual,
    withTenantContext: async <T>(
      _tenantId: string,
      fn: (tx: unknown) => Promise<T>,
    ): Promise<T> =>
      fn({
        select: () => ({
          from: () => ({
            where: () => ({
              limit: () => Promise.resolve([]),
            }),
          }),
        }),
      }),
  };
});

vi.mock("@platform/audit", () => ({
  writeAuditEntry: (...args: unknown[]) => writeAuditEntryMock(...args),
}));

vi.mock("../../services/outbound-data-register/service.js", async () => {
  const actual = await vi.importActual<Record<string, unknown>>(
    "../../services/outbound-data-register/service.js",
  );
  return {
    ...actual,
    listRegisterEntries: (...args: unknown[]) =>
      listRegisterEntriesMock(...args),
    getRegisterEntryWithChain: (...args: unknown[]) =>
      getRegisterEntryWithChainMock(...args),
    updateEntryDetails: (...args: unknown[]) => updateEntryDetailsMock(...args),
  };
});

vi.mock("../../services/outbound-data-register/coverage.js", () => ({
  listOpenNotices: (...args: unknown[]) => listOpenNoticesMock(...args),
  includeNoticeCategory: (...args: unknown[]) =>
    includeNoticeCategoryMock(...args),
}));

const { outboundDataRegisterRouter } = await import("./index.js");

function createTestApp(): Hono {
  const app = new Hono();
  app.onError(handleError);
  app.route("/outbound-data-register", outboundDataRegisterRouter);
  return app;
}

describe("outboundDataRegisterRouter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentAuth = {
      userId: "user-admin-1",
      tenantId: TENANT_A,
      roles: ["admin"],
      email: "admin@example.com",
      displayName: "Admin User",
      authMethod: "jwt",
    };
  });

  it("rejects non-admins, admin-scope API keys, and service keys with 403 on every route", async () => {
    const app = createTestApp();
    const unauthorizedIdentities: AuthContext[] = [
      { ...currentAuth, roles: ["agent"] },
      {
        ...currentAuth,
        userId: "apikey:key-1",
        roles: ["admin"],
        authMethod: "api_key",
      },
      {
        ...currentAuth,
        userId: "service:svc-1",
        roles: ["admin"],
        authMethod: undefined,
      },
      {
        ...currentAuth,
        userId: "future-machine-kind",
        roles: ["admin"],
        authMethod: undefined,
      },
    ];
    const routes = [
      { method: "GET", path: "/outbound-data-register" },
      { method: "GET", path: `/outbound-data-register/${ENTRY_ID}` },
      {
        method: "POST",
        path: `/outbound-data-register/${ENTRY_ID}/details`,
        body: JSON.stringify({ legalBasis: "6(1)(f)" }),
      },
      { method: "GET", path: "/outbound-data-register/export?format=json" },
      { method: "GET", path: "/outbound-data-register/notices" },
      {
        method: "POST",
        path: `/outbound-data-register/notices/${NOTICE_ID}/include`,
      },
    ];

    for (const auth of unauthorizedIdentities) {
      currentAuth = auth;
      for (const route of routes) {
        const res = await app.request(route.path, {
          method: route.method,
          headers: route.body
            ? { "Content-Type": "application/json" }
            : undefined,
          body: route.body,
        });
        expect(
          res.status,
          `${auth.userId} ${auth.roles.join(",")} -> ${route.method} ${route.path}`,
        ).toBe(403);
      }
    }
  });

  it("exports CSV with BOM, nosniff, no-store headers and writes export.requested audit without row values", async () => {
    listRegisterEntriesMock.mockResolvedValue([
      {
        id: ENTRY_ID,
        tenantId: TENANT_A,
        flowKind: "connector",
        flowId: "33333333-3333-4333-8333-333333333333",
        connectorInstallationId: null,
        registeredServiceId: null,
        recipientName: "=bad",
        recipientHosts: ["example.com"],
        categories: ["free_text_note"],
        deprecatedCategories: [],
        dataSubjects: ["The tenant's users; third parties"],
        purpose: "Syncing notes",
        receiverKeepsCopy: true,
        legalBasis: null,
        legalBasisRecorded: false,
        legalBasisNote: null,
        transferCountry: null,
        transferSafeguard: null,
        adminNote: null,
        status: "active",
        supersedesId: null,
        createdBy: "user-admin-1",
        createdByKind: "user",
        createdByDisplayName: "Admin User",
        createdAt: "2026-12-26T10:00:00.000Z",
        retiredBy: null,
        retiredByKind: null,
        retiredAt: null,
        retireReason: null,
      },
    ]);

    const app = createTestApp();
    const res = await app.request(
      "/outbound-data-register/export?format=csv&status=all",
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("text/csv; charset=utf-8");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect([bytes[0], bytes[1], bytes[2]]).toEqual([0xef, 0xbb, 0xbf]);
    const body = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
    expect(body.startsWith("\uFEFF")).toBe(true);
    expect(body).toContain("'=bad");

    expect(writeAuditEntryMock).toHaveBeenCalledTimes(1);
    const auditPayload = writeAuditEntryMock.mock.calls[0]?.[1] as {
      action: string;
      resourceType: string;
      metadata: Record<string, unknown>;
    };
    expect(auditPayload.action).toBe("export.requested");
    expect(auditPayload.resourceType).toBe("outbound_data_register");
    expect(auditPayload.metadata).toEqual({
      format: "csv",
      status: "all",
      rowCount: 1,
    });
  });

  it("maps REGISTER_CONFLICT to 409 and missing entry to 404", async () => {
    const app = createTestApp();
    getRegisterEntryWithChainMock.mockResolvedValue(null);
    const notFound = await app.request(`/outbound-data-register/${ENTRY_ID}`);
    expect(notFound.status).toBe(404);

    includeNoticeCategoryMock.mockRejectedValue(
      new DataRegisterError("REGISTER_CONFLICT", "conflict"),
    );
    const conflict = await app.request(
      `/outbound-data-register/notices/${NOTICE_ID}/include`,
      { method: "POST" },
    );
    expect(conflict.status).toBe(409);
  });

  it("rejects invalid legalBasis and oversized notes with 400 VALIDATION_ERROR", async () => {
    const app = createTestApp();
    const res = await app.request(
      `/outbound-data-register/${ENTRY_ID}/details`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          legalBasis: "invalid",
          adminNote: "x".repeat(1001),
        }),
      },
    );
    expect(res.status).toBe(400);
  });

  it("preserves omitted controller fields on partial details update", async () => {
    updateEntryDetailsMock.mockResolvedValue({ id: ENTRY_ID });
    const app = createTestApp();
    const res = await app.request(
      `/outbound-data-register/${ENTRY_ID}/details`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ adminNote: "updated note only" }),
      },
    );
    expect(res.status).toBe(200);
    const passed = updateEntryDetailsMock.mock.calls[0]?.[1] as Record<
      string,
      unknown
    >;
    expect(passed["adminNote"]).toBe("updated note only");
    expect("legalBasis" in passed).toBe(false);
    expect("legalBasisNote" in passed).toBe(false);
    expect("transferCountry" in passed).toBe(false);
    expect("transferSafeguard" in passed).toBe(false);
  });
});
