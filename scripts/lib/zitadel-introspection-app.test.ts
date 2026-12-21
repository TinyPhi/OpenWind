import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ensureIntrospectionApp,
  INTROSPECTION_APP_NAME,
  type ZitadelCall,
} from "./zitadel-introspection-app.js";

interface Seen {
  method: string;
  path: string;
  body: unknown;
}

function fakeZitadel(existing: { id: string; clientId: string } | null): {
  call: ZitadelCall;
  seen: Seen[];
} {
  const seen: Seen[] = [];
  const call: ZitadelCall = (method, path, body) => {
    seen.push({ method, path, body });
    if (path.endsWith("/apps/_search")) {
      return Promise.resolve({
        result: existing
          ? [
              {
                id: existing.id,
                name: INTROSPECTION_APP_NAME,
                apiConfig: { clientId: existing.clientId },
              },
            ]
          : [],
      });
    }
    if (path.endsWith("/apps/api")) {
      return Promise.resolve({
        appId: "new-app",
        clientId: "new-client",
        clientSecret: "new-secret",
      });
    }
    if (path.endsWith("/_generate_client_secret")) {
      return Promise.resolve({ clientSecret: "regenerated-secret" });
    }
    return Promise.reject(new Error(`unexpected call ${method} ${path}`));
  };
  return { call, seen };
}

const DEV = { rotate: false, production: false };
const APP = { id: "app-1", clientId: "client-1" };

describe("ensureIntrospectionApp (#1391)", () => {
  it("creates an API application with basic auth when there is none", async () => {
    const { call, seen } = fakeZitadel(null);
    const result = await ensureIntrospectionApp(call, "p1", {
      ...DEV,
      clientId: undefined,
      secret: undefined,
    });
    assert.deepEqual(result, {
      action: "created",
      clientId: "new-client",
      clientSecret: "new-secret",
    });
    const create = seen.find((s) => s.path.endsWith("/apps/api"));
    assert.equal(create?.method, "POST");
    assert.deepEqual(create?.body, {
      name: INTROSPECTION_APP_NAME,
      authMethodType: "API_AUTH_METHOD_TYPE_BASIC",
    });
  });

  it("creates it for a production deployment that only has the old machine user's pair", async () => {
    const { call } = fakeZitadel(null);
    const result = await ensureIntrospectionApp(call, "p1", {
      rotate: false,
      production: true,
      clientId: "platform-introspection",
      secret: "old-machine-secret",
    });
    assert.equal(result.action, "created");
  });

  it("keeps the stored pair when it is the application's", async () => {
    const { call, seen } = fakeZitadel(APP);
    const result = await ensureIntrospectionApp(call, "p1", {
      ...DEV,
      clientId: "client-1",
      secret: "stored-secret",
    });
    assert.deepEqual(result, { action: "kept" });
    assert.equal(seen.length, 1);
  });

  it("does not keep the old machine user's pair: it generates a new secret for the application", async () => {
    const { call, seen } = fakeZitadel(APP);
    const result = await ensureIntrospectionApp(call, "p1", {
      ...DEV,
      clientId: "platform-introspection",
      secret: "old-machine-secret",
    });
    assert.deepEqual(result, {
      action: "regenerated",
      clientId: "client-1",
      clientSecret: "regenerated-secret",
    });
    const gen = seen.find((s) => s.path.endsWith("/_generate_client_secret"));
    assert.equal(gen?.method, "POST");
    assert.match(gen?.path ?? "", /\/apps\/app-1\/api_config\//);
  });

  it("generates a secret when the application exists but nothing is stored", async () => {
    const { call } = fakeZitadel(APP);
    const result = await ensureIntrospectionApp(call, "p1", {
      ...DEV,
      clientId: undefined,
      secret: undefined,
    });
    assert.equal(result.action, "regenerated");
  });

  it("treats the placeholder from .env.example as no secret", async () => {
    const { call } = fakeZitadel(APP);
    const result = await ensureIntrospectionApp(call, "p1", {
      ...DEV,
      clientId: "client-1",
      secret: "your_introspection_client_secret",
    });
    assert.equal(result.action, "regenerated");
  });

  it("rotates on request even when the stored pair is the application's", async () => {
    const { call } = fakeZitadel(APP);
    const result = await ensureIntrospectionApp(call, "p1", {
      rotate: true,
      production: false,
      clientId: "client-1",
      secret: "stored-secret",
    });
    assert.equal(result.action, "regenerated");
  });

  it("leaves an existing application alone in production unless a rotation is asked for", async () => {
    const { call, seen } = fakeZitadel(APP);
    const left = await ensureIntrospectionApp(call, "p1", {
      rotate: false,
      production: true,
      clientId: undefined,
      secret: undefined,
    });
    assert.deepEqual(left, { action: "left" });
    assert.equal(seen.length, 1);

    const rotated = await ensureIntrospectionApp(call, "p1", {
      rotate: true,
      production: true,
      clientId: undefined,
      secret: undefined,
    });
    assert.equal(rotated.action, "regenerated");
  });

  it("lets a Zitadel error reach the caller", async () => {
    const call: ZitadelCall = () =>
      Promise.reject(new Error("503 unavailable"));
    await assert.rejects(
      ensureIntrospectionApp(call, "p1", {
        ...DEV,
        clientId: undefined,
        secret: undefined,
      }),
      /503/,
    );
  });
});
