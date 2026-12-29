import { describe, it, expect, beforeEach, vi } from "vitest";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import type * as PlatformAuth from "@platform/auth";
import type * as PlatformDb from "@platform/db";

type Env = { Variables: { auth: PlatformAuth.AuthContext } };

const { mockTenantContext } = vi.hoisted(() => ({
  mockTenantContext: vi.fn(),
}));

vi.mock("@platform/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof PlatformAuth>();
  return {
    ...actual,
    requireAuth: () => async (c: Context<Env>, next: Next) => {
      if (!c.req.header("Authorization")) {
        return c.json({ error: "UNAUTHORIZED" }, 401);
      }
      c.set("auth", {
        tenantId: "aaaaaaaa-0000-4000-8000-000000000001",
        userId: "user-1",
        displayName: "User One",
        roles: ["admin"],
        email: "test@example.com",
      });
      await next();
      return undefined;
    },
    requireRole: () => async (_c: Context, next: Next) => {
      await next();
    },
  };
});

vi.mock("@platform/db", async (importOriginal) => ({
  ...(await importOriginal<typeof PlatformDb>()),
  db: {},
  withTenantContext: mockTenantContext,
}));

// The real module opens a Redis connection when it is loaded.
vi.mock("../../lib/ticket-alerts-queue.js", () => ({
  ticketAlertsQueue: {},
  ticketAlertJobId: (id: string) => `alert-${id}`,
}));

const { entitiesRouter } = await import("./index.js");

const app = new Hono<Env>();
app.route("/entities", entitiesRouter);

const ID = "11111111-1111-4111-8111-111111111111";
const BAD = "not-an-id";

// Every parameter of every route, taken from the router itself so that a new route is covered too.
const cases = [
  ...new Map(
    entitiesRouter.routes
      .filter((r) => r.method !== "ALL" && r.path.includes(":"))
      .flatMap((r) =>
        [...r.path.matchAll(/:(\w+)/g)].map((m) => {
          const param = m[1] ?? "";
          return [
            `${r.method} ${r.path} ${param}`,
            { method: r.method, path: r.path, param },
          ] as const;
        }),
      ),
  ).values(),
].filter((c) => c.param !== "userId");

const fill = (path: string, bad?: string): string =>
  `/entities${path.replace(/:(\w+)/g, (_all, name: string) =>
    name === bad ? BAD : ID,
  )}`;

const headers = {
  Authorization: "Bearer test",
  "Content-Type": "application/json",
};

beforeEach(() => {
  mockTenantContext.mockReset();
  mockTenantContext.mockRejectedValue(new Error("stop at the database"));
});

describe("entities router — malformed ids", () => {
  it("finds the routes with ids", () => {
    expect(cases.length).toBeGreaterThan(50);
  });

  it.each(cases)(
    "answers 400 for a malformed $param on $method $path",
    async ({ method, path, param }) => {
      const res = await app.request(fill(path, param), { method, headers });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({
        error: "VALIDATION_ERROR",
        fields: [{ field: param }],
      });
      expect(mockTenantContext).not.toHaveBeenCalled();
    },
  );

  it("asks for sign-in first", async () => {
    const res = await app.request(`/entities/${BAD}`);
    expect(res.status).toBe(401);
  });

  it("lets a well-formed id through to the query", async () => {
    await app.request(`/entities/${ID}`, { headers });
    expect(mockTenantContext).toHaveBeenCalled();
  });

  it("does not ask for a uuid as the user id of an access grant", async () => {
    await app.request(`/entities/${ID}/access/254103210987654321`, {
      method: "DELETE",
      headers,
    });
    expect(mockTenantContext).toHaveBeenCalled();
  });

  it.each([
    ["GET", "/entities/search"],
    ["GET", "/entities/my-tickets"],
    ["POST", "/entities/bulk"],
    ["PATCH", "/entities/bulk"],
    ["POST", "/entities/bulk/state"],
  ])("does not read %s %s as an id", async (method, path) => {
    const res = await app.request(path, {
      method,
      headers,
      ...(method === "GET" ? {} : { body: "{}" }),
    });
    const body = (await res.json()) as { fields?: { field: string }[] };
    expect(body.fields?.map((f) => f.field) ?? []).not.toContain("id");
  });
});
