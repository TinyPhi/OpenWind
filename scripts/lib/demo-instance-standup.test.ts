import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  assertComposeIsLocal,
  assertLocalDocker,
  assertLocalIssuer,
  assertOperatorName,
  assertStackIsLocal,
  parseEnvFile,
  envFileSaysProduction,
  ensureOperator,
  ensureProvisioningAccount,
  ensureRole,
  findProjectId,
  encodeProvisioningKey,
  ENV_LEGACY_KEY_NAME,
  isManagedOverride,
  makeFetchCall,
  OVERRIDE_MARK,
  parseEnvKey,
  parseOverrideKey,
  upsertEnvLines,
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

describe("the settings in .env.local", () => {
  it("sets the two lines and keeps every other line, comment and blank line exactly", () => {
    const before =
      "# setup\nA=1\n\nZITADEL_ISSUER=http://localhost:8080\n# end\nB='two words'\n";
    const after = upsertEnvLines(before, {
      PLATFORM_ADMIN_MFA_DEV_BYPASS: "true",
    });
    assert.equal(after, `${before}PLATFORM_ADMIN_MFA_DEV_BYPASS=true\n`);
  });

  it("replaces a line that is already there, in place, and drops a repeated one", () => {
    const after = upsertEnvLines(
      "A=1\nPLATFORM_ADMIN_MFA_DEV_BYPASS=false\nB=2\nexport PLATFORM_ADMIN_MFA_DEV_BYPASS=false\n",
      { PLATFORM_ADMIN_MFA_DEV_BYPASS: "true" },
    );
    assert.equal(after, "A=1\nPLATFORM_ADMIN_MFA_DEV_BYPASS=true\nB=2\n");
  });

  it("removes the raw-JSON key line, which the config would read before the base64 one", () => {
    const after = upsertEnvLines(
      `A=1\n${ENV_LEGACY_KEY_NAME}={"old":"key"}\nB=2\n`,
      { ZITADEL_PROVISIONING_KEY_JSON: "bmV3" },
      [ENV_LEGACY_KEY_NAME],
    );
    assert.equal(after, "A=1\nB=2\nZITADEL_PROVISIONING_KEY_JSON=bmV3\n");
  });

  it("adds a final newline to a file that lacks one and keeps CRLF files CRLF", () => {
    assert.equal(upsertEnvLines("A=1", { X: "y" }), "A=1\nX=y\n");
    assert.equal(
      upsertEnvLines("A=1\r\nB=2\r\n", { X: "y" }),
      "A=1\r\nB=2\r\nX=y\r\n",
    );
  });

  it("starts a file from nothing", () => {
    assert.equal(upsertEnvLines("", { X: "y" }), "X=y\n");
  });

  it("refuses a value that spans lines", () => {
    assert.throws(
      () => upsertEnvLines("", { X: "a\nb" }),
      /more than one line/,
    );
  });

  it("writes the key as base64, and reads it back from the file", () => {
    const text = upsertEnvLines("A=1\n", {
      ZITADEL_PROVISIONING_KEY_JSON: encodeProvisioningKey(KEY),
    });
    assert.match(text, /^ZITADEL_PROVISIONING_KEY_JSON=[A-Za-z0-9+/=]+$/m);
    assert.deepEqual(parseEnvKey(text), KEY);
  });

  it("still reads a raw-JSON key an older setup wrote, and treats a damaged one as absent", () => {
    assert.deepEqual(
      parseEnvKey(`${ENV_LEGACY_KEY_NAME}=${JSON.stringify(KEY)}\n`),
      KEY,
    );
    assert.equal(parseEnvKey("ZITADEL_PROVISIONING_KEY_JSON=%%%\n"), null);
    assert.equal(parseEnvKey("A=1\n"), null);
    assert.equal(
      parseEnvKey(
        `ZITADEL_PROVISIONING_KEY_JSON=${Buffer.from('{"userId":"u"}').toString("base64")}\n`,
      ),
      null,
    );
  });
});

describe("an override file an earlier version wrote", () => {
  const OLD_OVERRIDE = [
    OVERRIDE_MARK,
    "services:",
    "  ow-backend:",
    "    environment:",
    '      PLATFORM_ADMIN_MFA_DEV_BYPASS: "true"',
    "  ow-worker:",
    "    environment:",
    `      ZITADEL_PROVISIONING_SERVICE_ACCOUNT_KEY: '${JSON.stringify(KEY)}'`,
    "",
  ].join("\n");

  it("is recognised and its key is read, so a key Zitadel still has can be kept", () => {
    assert.ok(isManagedOverride(OLD_OVERRIDE));
    assert.deepEqual(parseOverrideKey(OLD_OVERRIDE), KEY);
  });

  it("does not claim a file it did not write, and finds no key in one", () => {
    const other = "services:\n  ow-backend:\n    environment:\n      A: b\n";
    assert.equal(isManagedOverride(other), false);
    // Mentioning the marker below the first line, or lacking the line break after it, does not make a file ours.
    assert.equal(isManagedOverride(`services: {}\n${OVERRIDE_MARK}\n`), false);
    assert.equal(
      isManagedOverride(`${OVERRIDE_MARK} but hand-written\n`),
      false,
    );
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

describe("parseEnvFile and assertStackIsLocal", () => {
  const LOCAL =
    "ZITADEL_URL=http://zitadel:8080\nZITADEL_ISSUER=http://localhost:8080\n";
  const files = (dotEnvLocal: string | null, dotEnv: string | null = null) => ({
    dotEnv,
    dotEnvLocal,
  });

  it("reads KEY=value lines, strips quotes, skips comments and blanks", () => {
    assert.deepEqual(
      parseEnvFile(
        "# c\n\nA=1\nB = \"two\"\nC='three'\n  D=four  \nnot a line\n",
      ),
      { A: "1", B: "two", C: "three", D: "four" },
    );
  });

  it("accepts a laptop stack: localhost, the zitadel service name and host.docker.internal", () => {
    for (const url of [
      "http://localhost:8080",
      "http://zitadel:8080",
      "http://host.docker.internal:8080",
      "http://127.0.0.1:8080",
    ]) {
      assert.doesNotThrow(() =>
        assertStackIsLocal(
          "http://localhost:8080",
          files(`ZITADEL_URL=${url}\nZITADEL_ISSUER=http://localhost:8080\n`),
          {},
        ),
      );
    }
    assert.doesNotThrow(() =>
      assertStackIsLocal("http://localhost:8080", files(LOCAL), {}),
    );
  });

  it("refuses any Zitadel setting that is elsewhere, in .env.local, in .env or in the shell", () => {
    assert.throws(
      () =>
        assertStackIsLocal(
          "http://localhost:8080",
          files("ZITADEL_URL=https://id.example.com\n"),
          {},
        ),
      /ZITADEL_URL in \.env\.local points at "id\.example\.com"/,
    );
    // The reviewer's second route: Compose fills ${ZITADEL_URL} for the backend from .env, not .env.local.
    assert.throws(
      () =>
        assertStackIsLocal(
          "http://localhost:8080",
          files(LOCAL, "ZITADEL_URL=https://id.example.com\n"),
          {},
        ),
      /ZITADEL_URL in \.env points at "id\.example\.com"/,
    );
    assert.throws(
      () =>
        assertStackIsLocal("http://localhost:8080", files(LOCAL), {
          ZITADEL_ISSUER: "https://id.example.com",
        }),
      /ZITADEL_ISSUER in the shell/,
    );
    assert.throws(
      () =>
        assertStackIsLocal(
          "http://localhost:8080",
          files("ZITADEL_URL=not a url\n"),
          {},
        ),
      /not a URL/,
    );
  });

  it("refuses when there is no .env.local, and when --issuer is not the stack's own issuer", () => {
    assert.throws(
      () => assertStackIsLocal("http://localhost:8080", files(null), {}),
      /No \.env\.local/,
    );
    assert.throws(
      () => assertStackIsLocal("http://127.0.0.1:8080", files(LOCAL), {}),
      /not the stack's ZITADEL_ISSUER/,
    );
  });

  it("compares --issuer with the issuer that takes effect: the shell's first, then the files' (G4)", () => {
    // The file says localhost:8080, but the shell value is what Compose uses, so --issuer must match the shell's.
    assert.throws(
      () =>
        assertStackIsLocal("http://localhost:8080", files(LOCAL), {
          ZITADEL_ISSUER: "http://localhost:9999",
        }),
      /not the stack's ZITADEL_ISSUER \(http:\/\/localhost:9999\)/,
    );
    assert.doesNotThrow(() =>
      assertStackIsLocal("http://localhost:9999", files(LOCAL), {
        ZITADEL_ISSUER: "http://localhost:9999",
      }),
    );
  });
});

describe("assertComposeIsLocal: what Compose actually resolves", () => {
  const compose = (env: Record<string, unknown>, extra = {}) => ({
    services: { "ow-backend": { environment: env }, ...extra },
  });
  const LOCAL_ENV = {
    ZITADEL_ISSUER: "http://localhost:8080",
    ZITADEL_JWKS_URL: "http://host.docker.internal:8080/oauth/v2/keys",
    ZITADEL_INTROSPECTION_URL:
      "http://host.docker.internal:8080/oauth/v2/introspect",
    NODE_ENV: "local",
  };

  it("accepts the settings of a laptop stack", () => {
    assert.doesNotThrow(() =>
      assertComposeIsLocal(compose(LOCAL_ENV), "http://localhost:8080"),
    );
  });

  it("refuses a real Zitadel that reached the backend by any route, such as the JWKS URL built from .env", () => {
    assert.throws(
      () =>
        assertComposeIsLocal(
          compose({
            ...LOCAL_ENV,
            ZITADEL_JWKS_URL: "https://id.example.com/oauth/v2/keys",
          }),
          "http://localhost:8080",
        ),
      /ZITADEL_JWKS_URL .* "id\.example\.com"/,
    );
    assert.throws(
      () =>
        assertComposeIsLocal(
          compose(LOCAL_ENV, {
            "ow-worker": {
              environment: {
                ZITADEL_INTROSPECTION_URL: "https://id.example.com/x",
              },
            },
          }),
          "http://localhost:8080",
        ),
      /ow-worker/,
    );
  });

  it("refuses NODE_ENV=production resolved for any service, and a non-local external domain", () => {
    assert.throws(
      () =>
        assertComposeIsLocal(
          compose({ ...LOCAL_ENV, NODE_ENV: "production" }),
          "http://localhost:8080",
        ),
      /NODE_ENV=production/,
    );
    assert.throws(
      () =>
        assertComposeIsLocal(
          compose({
            ...LOCAL_ENV,
            ZITADEL_EXTERNAL_DOMAIN: "id.example.com:443",
          }),
          "http://localhost:8080",
        ),
      /ZITADEL_EXTERNAL_DOMAIN/,
    );
    assert.doesNotThrow(() =>
      assertComposeIsLocal(
        compose({ ...LOCAL_ENV, ZITADEL_EXTERNAL_DOMAIN: "localhost" }),
        "http://localhost:8080",
      ),
    );
  });

  it("fails closed: no configuration, or one without the backend, is refused, not trusted", () => {
    for (const bad of [
      null,
      {},
      { services: {} },
      { services: { "ow-worker": { environment: {} } } },
    ]) {
      assert.throws(
        () => assertComposeIsLocal(bad, "http://localhost:8080"),
        /no ow-backend/,
      );
    }
  });

  it("refuses when the issuer Compose resolves is not --issuer's origin", () => {
    assert.throws(
      () => assertComposeIsLocal(compose(LOCAL_ENV), "http://localhost:9999"),
      /not the stack's ZITADEL_ISSUER/,
    );
  });
});

describe("assertLocalDocker", () => {
  it("accepts a socket or a local tcp endpoint, and an unset value", () => {
    assert.doesNotThrow(() => assertLocalDocker(undefined, ""));
    assert.doesNotThrow(() =>
      assertLocalDocker(
        "unix:///var/run/docker.sock",
        "unix:///Users/a/.orbstack/run/docker.sock",
      ),
    );
    assert.doesNotThrow(() =>
      assertLocalDocker(
        "tcp://localhost:2375",
        "npipe:////./pipe/docker_engine",
      ),
    );
  });

  it("refuses a remote DOCKER_HOST or context", () => {
    assert.throws(
      () => assertLocalDocker("tcp://10.0.0.5:2375", ""),
      /DOCKER_HOST/,
    );
    assert.throws(
      () => assertLocalDocker(undefined, "ssh://deploy@build.example.com"),
      /docker context/,
    );
    assert.throws(() => assertLocalDocker("garbage", ""), /DOCKER_HOST/);
  });
});

describe("a conflict is an HTTP 409 or Zitadel's own code 6, not free text (S3)", () => {
  it("treats a 409 and a code-6 body as an existing role, and plain text as an error", async () => {
    const a = fake(
      {},
      { "/management/v1/projects/p1/roles": "HTTP 409 /x: {}" },
    );
    assert.equal(await ensureRole(a.call, TOKEN, "p1"), false);
    const b = fake(
      {},
      {
        "/management/v1/projects/p1/roles":
          'HTTP 400 /x: {"code":6,"message":"x"}',
      },
    );
    assert.equal(await ensureRole(b.call, TOKEN, "p1"), false);
    const c = fake(
      {},
      {
        "/management/v1/projects/p1/roles":
          "HTTP 500 /x: the thing already exists somewhere",
      },
    );
    await assert.rejects(() => ensureRole(c.call, TOKEN, "p1"), /500/);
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
    let seenRedirect: RequestInit["redirect"] | undefined;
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
        "/management/v1/users/svc-1/keys/_search": { result: [{ id: "k1" }] },
      },
      {
        "/admin/v1/members": "HTTP 409 /admin/v1/members: already exists",
      },
    );
    const r = await ensureProvisioningAccount(f.call, TOKEN, KEY);
    assert.deepEqual(r, { key: KEY, keyCreated: false, otherKeyIds: [] });
    assert.ok(!f.calls.some((c) => c.path.endsWith("/keys")));
  });

  it("mints a new key when Zitadel no longer has the one on file, instead of reporting it kept (G2)", async () => {
    const f = fake(
      {
        "/management/v1/users/_search": { result: [{ id: "svc-1" }] },
        "/admin/v1/members/_search": {
          result: [{ userId: "svc-1", roles: ["IAM_ORG_MANAGER"] }],
        },
        "/management/v1/users/svc-1/keys/_search": { result: [] },
        "/management/v1/users/svc-1/keys": {
          keyDetails: Buffer.from(JSON.stringify(KEY)).toString("base64"),
        },
      },
      { "/admin/v1/members": "HTTP 409 /admin/v1/members: already exists" },
    );
    const r = await ensureProvisioningAccount(f.call, TOKEN, KEY);
    assert.equal(r.keyCreated, true);
  });

  it("does not keep a key that Zitadel still lists but whose expiry has passed (S6)", async () => {
    const f = fake(
      {
        "/management/v1/users/_search": { result: [{ id: "svc-1" }] },
        "/admin/v1/members/_search": {
          result: [{ userId: "svc-1", roles: ["IAM_ORG_MANAGER"] }],
        },
        "/management/v1/users/svc-1/keys/_search": {
          result: [{ id: "k1", expirationDate: "2020-01-01T00:00:00Z" }],
        },
        "/management/v1/users/svc-1/keys": {
          keyDetails: Buffer.from(JSON.stringify(KEY)).toString("base64"),
        },
      },
      { "/admin/v1/members": "HTTP 409 /admin/v1/members: already exists" },
    );
    const r = await ensureProvisioningAccount(f.call, TOKEN, KEY);
    assert.equal(r.keyCreated, true);
    assert.deepEqual(
      r.otherKeyIds,
      [],
      "an expired key is not reported as another valid key",
    );
  });

  it("reports other valid keys the account has and removes none (G3)", async () => {
    const f = fake(
      {
        "/management/v1/users/_search": { result: [{ id: "svc-1" }] },
        "/admin/v1/members/_search": {
          result: [{ userId: "svc-1", roles: ["IAM_ORG_MANAGER"] }],
        },
        "/management/v1/users/svc-1/keys/_search": {
          result: [{ id: "k1" }, { id: "old" }],
        },
      },
      { "/admin/v1/members": "HTTP 409 /admin/v1/members: already exists" },
    );
    const r = await ensureProvisioningAccount(f.call, TOKEN, KEY);
    assert.deepEqual(r.otherKeyIds, ["old"]);
    assert.ok(!f.calls.some((c) => c.method === "DELETE"));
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
