import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";

// Mock @platform/telemetry
const mockAdd = vi.fn();
const mockRecord = vi.fn();
const mockAuthFailureAdd = vi.fn();

vi.mock("@platform/telemetry", () => ({
  httpRequestsTotal: { add: mockAdd },
  httpRequestDuration: { record: mockRecord },
  securityAuthFailuresTotal: { add: mockAuthFailureAdd },
}));

const { telemetry } = await import("./telemetry.js");

function makeApp() {
  const app = new Hono();
  // Mock auth context getter
  app.use("*", async (c, next) => {
    c.set("auth", { tenantId: "tenant-123" });
    await next();
  });
  app.use("*", telemetry());
  app.get("/test", (c) => c.text("success"));
  app.get("/metrics", (c) => c.text("metrics"));
  app.get("/admin/users", (c) => c.json({ error: "UNAUTHORIZED" }, 401));
  app.get("/platform-admin/tenants", (c) =>
    c.json({ error: "FORBIDDEN" }, 403),
  );
  app.get("/third-party/tickets", (c) => c.json({ error: "FORBIDDEN" }, 403));
  return app;
}

describe("telemetry middleware", () => {
  beforeEach(() => {
    mockAdd.mockClear();
    mockRecord.mockClear();
    mockAuthFailureAdd.mockClear();
  });

  it("records request count and duration metrics", async () => {
    const app = makeApp();
    const res = await app.request("/test", { method: "GET" });

    expect(res.status).toBe(200);
    expect(mockAdd).toHaveBeenCalledTimes(1);
    expect(mockAdd).toHaveBeenCalledWith(1, {
      method: "GET",
      route: "/test",
      status: "200",
      tenant_id: "tenant-123",
    });

    expect(mockRecord).toHaveBeenCalledTimes(1);
    expect(mockRecord).toHaveBeenCalledWith(expect.any(Number), {
      method: "GET",
      route: "/test",
      status: "200",
      tenant_id: "tenant-123",
    });
  });

  it("skips /metrics endpoint", async () => {
    const app = makeApp();
    const res = await app.request("/metrics", { method: "GET" });

    expect(res.status).toBe(200);
    expect(mockAdd).not.toHaveBeenCalled();
    expect(mockRecord).not.toHaveBeenCalled();
    expect(mockAuthFailureAdd).not.toHaveBeenCalled();
  });

  it("records securityAuthFailuresTotal on 401/403 by surface", async () => {
    const app = makeApp();

    await app.request("/admin/users", { method: "GET" });
    expect(mockAuthFailureAdd).toHaveBeenCalledWith(1, {
      surface: "api",
      reason: "unauthorized",
    });

    await app.request("/platform-admin/tenants", { method: "GET" });
    expect(mockAuthFailureAdd).toHaveBeenCalledWith(1, {
      surface: "platform_admin",
      reason: "forbidden",
    });

    await app.request("/third-party/tickets", { method: "GET" });
    expect(mockAuthFailureAdd).toHaveBeenCalledWith(1, {
      surface: "third_party",
      reason: "forbidden",
    });
  });
});
