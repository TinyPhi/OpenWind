import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  assertLocalIssuer,
  assertOperatorName,
  envFileSaysProduction,
  ensureOperator,
  ensureProvisioningAccount,
  ensureRole,
  findProjectId,
  isManagedOverride,
  makeFetchCall,
  parseOverrideKey,
  renderOverride,
  type ProvisioningKey,
  type ZitadelCall,
} from "./demo-instance-standup.js";

const TOKEN = "pat";
const KEY: ProvisioningKey = {
  type: "serviceaccount",
  keyId: "k1",
  key: "-----BEGIN RSA PRIVATE KEY-----\\nabc\\n-----END RSA PRIVATE KEY-----\\n",
  userId: "svc-1",
};

/** A fake Zitadel: records calls, answers by path, and can be told to answer a path with an error. */
function fake(
  answers: Record<string, unknown>,
  errors: Record<string, string> = {},
) {
  const calls: Array<{ path: string; method: string; body: unknown }> = [];
  const call: ZitadelCall = (path, _token, options = {}) => {
    calls.push({ path, method: options.method ?? "GET", body: options.body });
    const err = errors[path];
    if (err) return Promise.reject(new Error(err));
    return Promise.resolve(answers[path] ?? {});
  };
  return { call, calls };
}

describe("assertLocalIssuer", () => {
  it("accepts localhost, 127.0.0.1 and ::1, with or without a port", () => {
    for (const url of [
      "http://localhost:8080",
      "http://127.0.0.1:8080",
      "http://[::1]:8080",
      "http://localhost",
    ]) {
      assert.doesNotThrow(() => assertLocalIssuer(url));
    }
  });

  it("refuses any other host, so the MFA bypass can never be switched on for a real server", () => {
    for (const url of [
      "https://auth.example.com",
      "http://10.0.0.5:8080",
      "http://localhost.evil.test",
      "http://zitadel:8080",
    ]) {
      assert.throws(() => assertLocalIssuer(url), /Refusing to run against/);
    }
  });

  it("refuses NODE_ENV=production even for a local issuer", () => {
    assert.throws(
      () => assertLocalIssuer("http://localhost:8080", "production"),
      /NODE_ENV=production/,
    );
  });

  it("refuses something that is not a URL", () => {
    assert.throws(() => assertLocalIssuer("not a url"), /not a URL/);
  });
});

describe("the compose override", () => {
  it("round-trips the key and carries the MFA bypass for the backend and the key for the worker", () => {
    const text = renderOverride(KEY);
    assert.ok(isManagedOverride(text));
    assert.deepEqual(parseOverrideKey(text), KEY);
    assert.match(
      text,
      /ow-backend:\n {4}environment:\n {6}PLATFORM_ADMIN_MFA_DEV_BYPASS: "true"/,
    );
    assert.match(
      text,
      /ow-worker:\n {4}environment:\n {6}ZITADEL_PROVISIONING_SERVICE_ACCOUNT_KEY: '/,
    );
  });

  it("refuses a key that cannot be quoted safely in a compose file", () => {
    assert.throws(
      () => renderOverride({ ...KEY, key: "it's" }),
      /cannot be written/,
    );
    assert.throws(
      () => renderOverride({ ...KEY, key: "a$b" }),
      /cannot be written/,
    );
  });

  it("does not claim a file it did not write, and finds no key in one", () => {
    const other = "services:\n  ow-backend:\n    environment:\n      A: b\n";
    assert.equal(isManagedOverride(other), false);
    assert.equal(parseOverrideKey(other), null);
  });

  it("treats a damaged key as absent so it is replaced", () => {
    assert.equal(
      parseOverrideKey(
        "ZITADEL_PROVISIONING_SERVICE_ACCOUNT_KEY: '{not json}'\n",
      ),
      null,
    );
    assert.equal(
      parseOverrideKey(
        'ZITADEL_PROVISIONING_SERVICE_ACCOUNT_KEY: \'{"userId":"u"}\'\n',
      ),
      null,
    );
  });
});

describe("envFileSaysProduction and assertOperatorName", () => {
  it("reads NODE_ENV=production from an env file, quoted or not, and nothing else", () => {
    assert.equal(envFileSaysProduction("A=1\nNODE_ENV=production\n"), true);
    assert.equal(envFileSaysProduction('NODE_ENV="production"'), true);
    assert.equal(envFileSaysProduction("  NODE_ENV = 'production'  "), true);
    assert.equal(envFileSaysProduction("NODE_ENV=local\n"), false);
    assert.equal(envFileSaysProduction("# NODE_ENV=production\n"), false);
    assert.equal(envFileSaysProduction("MY_NODE_ENV=production\n"), false);
  });

  it("accepts plain operator names and rejects the provisioning account and odd names", () => {
    assert.doesNotThrow(() => assertOperatorName("demo.operator"));
    assert.throws(() => assertOperatorName("ow-provisioning"), /cannot be/);
    for (const bad of ["a@b.c", "x", "-start", "has space", "a/b"]) {
      assert.throws(() => assertOperatorName(bad), /not a valid operator/);
    }
  });
});

describe("makeFetchCall", () => {
  it("refuses to follow a redirect, which would carry a request body elsewhere", async () => {
    let seenRedirect: RequestRedirect | undefined;
    const fetchImpl = ((_url: string, init: RequestInit) => {
      seenRedirect = init.redirect;
      return Promise.resolve(new Response("{}", { status: 200 }));
    }) as unknown as typeof fetch;
    await makeFetchCall("http://localhost:8080", fetchImpl)("/x", TOKEN);
    assert.equal(seenRedirect, "error");
  });

  it("sends the bearer token and a JSON body, and throws an error that names the status", async () => {
    const seen: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = ((url: string, init: RequestInit) => {
      seen.push({ url, init });
      return Promise.resolve(
        new Response('{"message":"already exists"}', { status: 409 }),
      );
    }) as unknown as typeof fetch;
    const call = makeFetchCall("http://localhost:8080/", fetchImpl);
    await assert.rejects(
      () => call("/x", TOKEN, { method: "POST", body: { a: 1 } }),
      /HTTP 409 \/x/,
    );
    assert.equal(seen[0]?.url, "http://localhost:8080/x");
    assert.equal(
      (seen[0]?.init.headers as Record<string, string>).Authorization,
      "Bearer pat",
    );
    assert.equal(seen[0]?.init.body, '{"a":1}');
  });
});

describe("findProjectId and ensureRole", () => {
  it("finds the OpenWind project and fails clearly when setup has not run", async () => {
    const ok = fake({
      "/management/v1/projects/_search": {
        result: [
          { id: "p0", name: "ZITADEL" },
          { id: "p1", name: "OpenWind" },
        ],
      },
    });
    assert.equal(await findProjectId(ok.call, TOKEN), "p1");
    const none = fake({
      "/management/v1/projects/_search": {
        result: [{ id: "p0", name: "ZITADEL" }],
      },
    });
    await assert.rejects(
      () => findProjectId(none.call, TOKEN),
      /has setup.sh finished/,
    );
  });

  it("creates the role once and treats an existing role as success", async () => {
    const f = fake({});
    assert.equal(await ensureRole(f.call, TOKEN, "p1"), true);
    const again = fake(
      {},
      {
        "/management/v1/projects/p1/roles":
          "HTTP 409 /management/v1/projects/p1/roles: already exists",
      },
    );
    assert.equal(await ensureRole(again.call, TOKEN, "p1"), false);
    const broken = fake(
      {},
      { "/management/v1/projects/p1/roles": "HTTP 500 boom" },
    );
    await assert.rejects(() => ensureRole(broken.call, TOKEN, "p1"), /500/);
  });
});

describe("ensureOperator", () => {
  it("creates a missing operator with a generated password and grants the role", async () => {
    const f = fake({
      "/management/v1/users/_search": { result: [] },
      "/management/v1/users/human/_import": { userId: "u1" },
    });
    const r = await ensureOperator(
      f.call,
      TOKEN,
      "demo.operator",
      "p1",
      () => "generated-pw",
    );
    assert.deepEqual(r, { userId: "u1", password: "generated-pw" });
    const imported = f.calls.find((c) => c.path.endsWith("/_import"));
    assert.equal(
      (imported?.body as { password: string }).password,
      "generated-pw",
    );
    const grant = f.calls.find(
      (c) => c.path === "/management/v1/users/u1/grants",
    );
    assert.deepEqual((grant?.body as { roleKeys: string[] }).roleKeys, [
      "platform_admin",
    ]);
  });

  it("reuses an existing operator, never creates one and never returns a password", async () => {
    const f = fake({
      "/management/v1/users/_search": { result: [{ id: "u9" }] },
    });
    const r = await ensureOperator(f.call, TOKEN, "demo.operator", "p1", () => {
      throw new Error("must not generate a password for an existing user");
    });
    assert.deepEqual(r, { userId: "u9", password: null });
    assert.ok(!f.calls.some((c) => c.path.endsWith("/_import")));
  });
});

describe("ensureProvisioningAccount", () => {
  const keyDetails = Buffer.from(
    JSON.stringify({ ...KEY, userId: "svc-new" }),
  ).toString("base64");

  it("creates the account, gives it IAM_ORG_MANAGER only, and mints a key", async () => {
    const f = fake({
      "/management/v1/users/_search": { result: [] },
      "/management/v1/users/machine": { userId: "svc-new" },
      "/management/v1/users/svc-new/keys": { keyDetails },
    });
    const r = await ensureProvisioningAccount(f.call, TOKEN, null);
    assert.equal(r.keyCreated, true);
    assert.equal(r.key.userId, "svc-new");
    const member = f.calls.find((c) => c.path === "/admin/v1/members");
    assert.deepEqual((member?.body as { roles: string[] }).roles, [
      "IAM_ORG_MANAGER",
    ]);
  });

  it("keeps the key already on file when it belongs to the existing account, and mints nothing", async () => {
    const f = fake(
      {
        "/management/v1/users/_search": { result: [{ id: "svc-1" }] },
        "/admin/v1/members/_search": {
          result: [{ userId: "svc-1", roles: ["IAM_ORG_MANAGER"] }],
        },
      },
      {
        "/admin/v1/members": "HTTP 409 /admin/v1/members: already exists",
      },
    );
    const r = await ensureProvisioningAccount(f.call, TOKEN, KEY);
    assert.deepEqual(r, { key: KEY, keyCreated: false });
    assert.ok(!f.calls.some((c) => c.path.endsWith("/keys")));
  });

  it("refuses to write a key for an account that already holds a wider instance role", async () => {
    const f = fake(
      {
        "/management/v1/users/_search": { result: [{ id: "svc-1" }] },
        "/admin/v1/members/_search": {
          result: [{ userId: "svc-1", roles: ["IAM_OWNER"] }],
        },
      },
      { "/admin/v1/members": "HTTP 409 /admin/v1/members: already exists" },
    );
    await assert.rejects(
      () => ensureProvisioningAccount(f.call, TOKEN, KEY),
      /IAM_OWNER/,
    );
    assert.ok(
      !f.calls.some((c) => c.path.endsWith("/keys")),
      "no key may be minted",
    );
  });

  it("refuses when the account's roles cannot be read", async () => {
    const f = fake(
      {
        "/management/v1/users/_search": { result: [{ id: "svc-1" }] },
        "/admin/v1/members/_search": { result: [] },
      },
      { "/admin/v1/members": "HTTP 409 /admin/v1/members: already exists" },
    );
    await assert.rejects(
      () => ensureProvisioningAccount(f.call, TOKEN, KEY),
      /no readable role/,
    );
  });

  it("mints a new key when the file's key belongs to a different account", async () => {
    const f = fake({
      "/management/v1/users/_search": { result: [{ id: "svc-new" }] },
      "/management/v1/users/svc-new/keys": { keyDetails },
    });
    const r = await ensureProvisioningAccount(f.call, TOKEN, KEY);
    assert.equal(r.keyCreated, true);
  });

  it("mints a new key when there is none on file", async () => {
    const f = fake({
      "/management/v1/users/_search": { result: [{ id: "svc-new" }] },
      "/management/v1/users/svc-new/keys": { keyDetails },
    });
    assert.equal(
      (await ensureProvisioningAccount(f.call, TOKEN, null)).keyCreated,
      true,
    );
  });
});
