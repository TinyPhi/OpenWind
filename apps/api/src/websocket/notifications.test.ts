import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createServer, type Server } from "node:http";
import { createConnection } from "node:net";
import { WebSocket as WsClient } from "ws";

// ── Boundary mocks (matches the existing convention in add-comment.test.ts /
// resolve-access-request.test.ts / notification-worker.test.ts — mock
// @platform/db and @platform/auth at the module boundary, not the real DB) ──

let claims: {
  sub: string;
  roles?: string[];
  orgId?: string;
  expiresAt?: number;
} | null = { sub: "u-1" };
const mockTenantAccessRefusal = vi.fn(
  (_tenantId: string, _ip: string): Promise<string | null> =>
    Promise.resolve(null),
);
// Defaults to "the token's tenant"; individual tests override it to model an org mapped to
// a sandbox tenant, or an unmapped org in production.
const mockResolveTenantIdForAuth = vi.fn(
  (auth: { tenantId: string }): Promise<string | null> =>
    Promise.resolve(auth.tenantId),
);

vi.mock("@platform/auth", () => ({
  getIdentityProvider: () => ({
    verify: {
      token: (_token: string) =>
        Promise.resolve(
          claims && {
            ...claims,
            roles: claims.roles ?? [],
            expiresAt: claims.expiresAt ?? null,
          },
        ),
    },
  }),
  authContextFromIdentity: (c: { sub: string; roles?: string[] }) => ({
    userId: c.sub,
    tenantId: "t-1",
    roles: c.roles?.length ? c.roles : ["user"],
    orgId: undefined,
  }),
  resolveTenantIdForAuth: (auth: { tenantId: string }) =>
    mockResolveTenantIdForAuth(auth),
  tenantAccessRefusal: (tenantId: string, ip: string) =>
    mockTenantAccessRefusal(tenantId, ip),
  clientIpFrom: (peerIp: string) => peerIp,
  PLATFORM_ADMIN_ROLE: "platform_admin",
}));

vi.mock("@platform/config", () => ({
  env: { NODE_ENV: "test" },
}));

vi.mock("@platform/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const entityInstancesTable = { id: "entity_instances.id" };
vi.mock("@platform/db", () => ({
  entityInstances: entityInstancesTable,
  withTenantContext: (_tenantId: unknown, fn: (tx: unknown) => unknown) =>
    fn({
      select: () => ({
        from: () => ({
          where: () => ({
            limit: () =>
              Promise.resolve([
                {
                  createdBy: "u-owner",
                  assignedTo: null,
                  fields: {},
                  workflowId: null,
                },
              ]),
          }),
        }),
      }),
    }),
}));

// hasEntityAccess is the actual read-access gate — stub it so each test
// controls whether the connecting user is allowed into the room, independent
// of the entityInstances row shape above.
let accessGranted = true;
let accessChecks = 0;
// A test holds this open so later frames arrive while the first check is still running.
let accessGate: Promise<void> = Promise.resolve();
vi.mock("../lib/entity-access.js", () => ({
  hasEntityAccess: () => {
    accessChecks += 1;
    return accessGate.then(() => accessGranted);
  },
}));

let redisSubscribeHandler: ((channel: string, message: string) => void) | null =
  null;
const mockRedis = {
  duplicate: () => mockRedis,
  subscribe: vi.fn().mockResolvedValue(undefined),
  publish: vi.fn().mockResolvedValue(undefined),
  quit: vi.fn().mockResolvedValue(undefined),
  on: (_event: string, handler: (channel: string, message: string) => void) => {
    redisSubscribeHandler = handler;
  },
};
vi.mock("@platform/redis", () => ({
  getRedis: () => mockRedis,
  NOTIFICATION_PUSH_CHANNEL: "notification:push",
}));

const { attachNotificationWebSocket, stopNotificationWebSocket } =
  await import("./notifications.js");

let server: Server;
let port: number;

async function startServer(): Promise<void> {
  server = createServer();
  attachNotificationWebSocket(server);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      port = typeof addr === "object" && addr ? addr.port : 0;
      resolve();
    });
  });
}

function connect(): Promise<WsClient> {
  return new Promise((resolve, reject) => {
    const ws = new WsClient(
      `ws://127.0.0.1:${port}/ws/notifications?token=fake`,
    );
    ws.once("open", () => resolve(ws));
    ws.once("error", reject);
  });
}

function waitForMessage(ws: WsClient): Promise<unknown> {
  return new Promise((resolve) => {
    ws.once("message", (data: Buffer) => {
      resolve(JSON.parse(data.toString()));
    });
  });
}

describe("notifications websocket — ticket rooms (docs/specs/ticket-live-updates.md)", () => {
  beforeEach(async () => {
    accessGranted = true;
    claims = { sub: "u-1" };
    redisSubscribeHandler = null;
    await startServer();
  });

  afterEach(async () => {
    await stopNotificationWebSocket();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("delivers a room push to a subscribed connection with read access", async () => {
    const ws = await connect();
    const subscribedPromise = waitForMessage(ws);
    ws.send(JSON.stringify({ type: "subscribe_ticket", instanceId: "i-1" }));
    // Wait for the server's subscribed_ticket confirmation rather than a
    // fixed delay (PR #376 review L2) — deterministic under CI load.
    await subscribedPromise;

    const messagePromise = waitForMessage(ws);
    redisSubscribeHandler?.(
      "notification:push",
      JSON.stringify({
        kind: "room",
        tenantId: "t-1",
        instanceId: "i-1",
        message: { type: "comment.created", instanceId: "i-1" },
      }),
    );

    const received = (await messagePromise) as { type: string };
    expect(received.type).toBe("comment.created");
    ws.close();
  });

  it("never joins the room when the caller lacks read access to the instance", async () => {
    accessGranted = false;
    const ws = await connect();
    ws.send(JSON.stringify({ type: "subscribe_ticket", instanceId: "i-2" }));
    await new Promise((r) => setTimeout(r, 20));

    let received: unknown = null;
    ws.once("message", (data: Buffer) => {
      received = JSON.parse(data.toString());
    });
    redisSubscribeHandler?.(
      "notification:push",
      JSON.stringify({
        kind: "room",
        tenantId: "t-1",
        instanceId: "i-2",
        message: { type: "comment.created", instanceId: "i-2" },
      }),
    );
    await new Promise((r) => setTimeout(r, 20));

    expect(received).toBeNull();
    ws.close();
  });

  it("never cross-delivers a room push to a different tenant sharing the same instanceId", async () => {
    const ws = await connect(); // registers as tenantId "t-1" per the auth mock
    const subscribedPromise = waitForMessage(ws);
    ws.send(JSON.stringify({ type: "subscribe_ticket", instanceId: "i-3" }));
    await subscribedPromise;

    let received: unknown = null;
    ws.once("message", (data: Buffer) => {
      received = JSON.parse(data.toString());
    });
    // Same instanceId, a different tenant's push — must not reach this
    // connection even though the room key would collide on instanceId alone.
    redisSubscribeHandler?.(
      "notification:push",
      JSON.stringify({
        kind: "room",
        tenantId: "t-OTHER",
        instanceId: "i-3",
        message: { type: "comment.created", instanceId: "i-3" },
      }),
    );
    await new Promise((r) => setTimeout(r, 20));

    expect(received).toBeNull();
    ws.close();
  });

  it("stops delivering room pushes after unsubscribe_ticket", async () => {
    const ws = await connect();
    const subscribedPromise = waitForMessage(ws);
    ws.send(JSON.stringify({ type: "subscribe_ticket", instanceId: "i-4" }));
    await subscribedPromise;
    ws.send(JSON.stringify({ type: "unsubscribe_ticket", instanceId: "i-4" }));
    // unsubscribe_ticket has no confirmation frame — it's a fire-and-forget
    // map removal with no async work, so a short fixed delay here is enough
    // to let the synchronous handler run before the push is simulated.
    await new Promise((r) => setTimeout(r, 20));

    let received: unknown = null;
    ws.once("message", (data: Buffer) => {
      received = JSON.parse(data.toString());
    });
    redisSubscribeHandler?.(
      "notification:push",
      JSON.stringify({
        kind: "room",
        tenantId: "t-1",
        instanceId: "i-4",
        message: { type: "comment.created", instanceId: "i-4" },
      }),
    );
    await new Promise((r) => setTimeout(r, 20));

    expect(received).toBeNull();
    ws.close();
  });

  it("stops delivering room pushes after the connection closes, without an explicit unsubscribe", async () => {
    const ws = await connect();
    const subscribedPromise = waitForMessage(ws);
    ws.send(JSON.stringify({ type: "subscribe_ticket", instanceId: "i-5" }));
    await subscribedPromise;
    ws.close();
    await new Promise((r) => setTimeout(r, 20));

    // Publishing after close must not throw even though the room no longer
    // has any live connection — this asserts via absence of an unhandled
    // rejection/throw, since there's no socket left to assert a message on.
    expect(() =>
      redisSubscribeHandler?.(
        "notification:push",
        JSON.stringify({
          kind: "room",
          tenantId: "t-1",
          instanceId: "i-5",
          message: { type: "comment.created", instanceId: "i-5" },
        }),
      ),
    ).not.toThrow();
  });
});

describe("notifications websocket — tenant resolution", () => {
  beforeEach(async () => {
    accessGranted = true;
    claims = { sub: "u-1" };
    redisSubscribeHandler = null;
    mockResolveTenantIdForAuth.mockImplementation((auth) =>
      Promise.resolve(auth.tenantId),
    );
    await startServer();
  });

  afterEach(async () => {
    await stopNotificationWebSocket();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  // A sandbox user's token carries the dev tenant outside production; the connection must
  // register under the tenant their org maps to, or pushes cross tenants.
  it("registers the connection under the tenant resolved from the token's org", async () => {
    mockResolveTenantIdForAuth.mockResolvedValue("t-sandbox");
    const ws = await connect();
    const subscribed = waitForMessage(ws);
    ws.send(JSON.stringify({ type: "subscribe_ticket", instanceId: "i-9" }));
    await subscribed;

    let devTenantPush: unknown = null;
    ws.once("message", (data: Buffer) => {
      devTenantPush = JSON.parse(data.toString());
    });
    redisSubscribeHandler?.(
      "notification:push",
      JSON.stringify({
        kind: "room",
        tenantId: "t-1",
        instanceId: "i-9",
        message: { type: "comment.created", instanceId: "i-9" },
      }),
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(devTenantPush).toBeNull();

    const sandboxPush = waitForMessage(ws);
    redisSubscribeHandler?.(
      "notification:push",
      JSON.stringify({
        kind: "room",
        tenantId: "t-sandbox",
        instanceId: "i-9",
        message: { type: "comment.created", instanceId: "i-9" },
      }),
    );
    expect(((await sandboxPush) as { type: string }).type).toBe(
      "comment.created",
    );
    ws.close();
  });

  it("refuses the connection when no tenant can be resolved", async () => {
    mockResolveTenantIdForAuth.mockResolvedValue(null);

    await expect(connect()).rejects.toBeDefined();
  });
});

describe("notifications websocket — access checks (#1686)", () => {
  beforeEach(async () => {
    accessGranted = true;
    claims = { sub: "u-1" };
    mockTenantAccessRefusal.mockClear();
    mockResolveTenantIdForAuth.mockImplementation((auth) =>
      Promise.resolve(auth.tenantId),
    );
    await startServer();
  });

  afterEach(async () => {
    await stopNotificationWebSocket();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it.each([
    "TENANT_SUSPENDED",
    "TENANT_NOT_FOUND",
    "TENANT_TRIAL_EXPIRED",
    "IP_NOT_ALLOWED",
  ])("refuses the connection on %s", async (refusal) => {
    mockTenantAccessRefusal.mockResolvedValueOnce(refusal);
    await expect(connect()).rejects.toThrow();
    expect(mockTenantAccessRefusal).toHaveBeenCalledWith("t-1", "127.0.0.1");
  });

  it("refuses the connection when the check cannot be made", async () => {
    mockTenantAccessRefusal.mockRejectedValueOnce(new Error("db down"));
    await expect(connect()).rejects.toThrow();
  });

  it("refuses a platform operator's token", async () => {
    claims = { sub: "op-1", roles: ["platform_admin"] };
    await expect(connect()).rejects.toThrow();
  });

  it("closes the connection when the token expires", async () => {
    claims = { sub: "u-1", expiresAt: Date.now() / 1000 + 0.2 };
    const ws = await connect();
    const code = await new Promise<number>((resolve) =>
      ws.once("close", resolve),
    );
    expect(code).toBe(4001);
  });

  it("counts rooms still being checked against the cap", async () => {
    const ws = await connect();
    const joined: unknown[] = [];
    ws.on("message", (data: Buffer) => joined.push(data.toString()));
    for (let i = 0; i < 15; i++)
      ws.send(
        JSON.stringify({ type: "subscribe_ticket", instanceId: `i-${i}` }),
      );
    await new Promise((r) => setTimeout(r, 100));
    expect(joined).toHaveLength(10);
    ws.close();
  });

  it("starts one access check for a burst of the same ticket id", async () => {
    accessChecks = 0;
    let release: () => void = () => {};
    accessGate = new Promise((resolve) => (release = resolve));
    const ws = await connect();
    for (let i = 0; i < 15; i++)
      ws.send(JSON.stringify({ type: "subscribe_ticket", instanceId: "i-1" }));
    await new Promise((r) => setTimeout(r, 100));
    expect(accessChecks).toBe(1);
    release();
    accessGate = Promise.resolve();
    ws.close();
  });

  it("survives an upgrade path that is not a URL", async () => {
    const reply = await new Promise<void>((resolve) => {
      const socket = createConnection(port, "127.0.0.1", () =>
        socket.write(
          "GET //[ HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n",
        ),
      );
      socket.on("close", () => resolve());
    });
    expect(reply).toBeUndefined();
    (await connect()).close();
  });

  it("survives a connection reset while the checks are running", async () => {
    let release: (value: string | null) => void = () => {};
    mockTenantAccessRefusal.mockImplementationOnce(
      () => new Promise((resolve) => (release = resolve)),
    );
    const socket = createConnection(port, "127.0.0.1", () =>
      socket.write(
        "GET /ws/notifications?token=fake HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n",
      ),
    );
    await new Promise((r) => setTimeout(r, 30));
    socket.resetAndDestroy();
    await new Promise((r) => setTimeout(r, 30));
    release(null);
    (await connect()).close();
  });
});
