import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ZitadelTargetError,
  assertIssuer,
  resolveZitadelTarget,
  signInUris,
} from "./zitadel-target.js";

const external = {
  ZITADEL_DEPLOYMENT: "external",
  ZITADEL_URL: "https://login.example.com",
};

describe("resolveZitadelTarget: local", () => {
  it("is the default and keeps today's addresses", () => {
    assert.deepEqual(resolveZitadelTarget({}, false), {
      deployment: "local",
      apiBase: "http://localhost:8080",
      hostHeader: "localhost",
      browserUrl: "http://localhost:8080",
      healthUrl: "http://localhost:8080/healthz",
      demoUsers: true,
    });
  });

  it("uses the internal Docker address inside the bootstrap container", () => {
    const target = resolveZitadelTarget(
      {
        ZITADEL_EXTERNAL_DOMAIN: "id.example.com",
        ZITADEL_EXTERNALSECURE: "true",
      },
      true,
    );
    assert.equal(target.apiBase, "http://zitadel:8080");
    assert.equal(target.healthUrl, "http://zitadel:8080/healthz");
    assert.equal(target.hostHeader, "id.example.com");
    assert.equal(target.browserUrl, "https://id.example.com");
  });

  it("shows the host port for a plain http domain", () => {
    const target = resolveZitadelTarget(
      { ZITADEL_EXTERNAL_DOMAIN: "id.example.com", ZITADEL_HOST_PORT: "9080" },
      false,
    );
    assert.equal(target.browserUrl, "http://id.example.com:9080");
    assert.equal(target.apiBase, "http://localhost:9080");
  });

  it("honours ZITADEL_BOOTSTRAP_URL", () => {
    const target = resolveZitadelTarget(
      { ZITADEL_BOOTSTRAP_URL: "http://other:8080" },
      true,
    );
    assert.equal(target.apiBase, "http://other:8080");
  });

  it("does not switch to external because ZITADEL_URL is set", () => {
    const target = resolveZitadelTarget(
      { ZITADEL_URL: "https://login.example.com" },
      false,
    );
    assert.equal(target.deployment, "local");
    assert.equal(target.apiBase, "http://localhost:8080");
  });
});

describe("resolveZitadelTarget: external", () => {
  it("uses ZITADEL_URL for every address and creates no demo users", () => {
    assert.deepEqual(resolveZitadelTarget(external, true), {
      deployment: "external",
      apiBase: "https://login.example.com",
      hostHeader: "login.example.com",
      browserUrl: "https://login.example.com",
      healthUrl: "https://login.example.com/.well-known/openid-configuration",
      demoUsers: false,
    });
  });

  it("accepts a trailing slash and keeps a port", () => {
    const target = resolveZitadelTarget(
      { ...external, ZITADEL_URL: "https://login.example.com:8443/" },
      false,
    );
    assert.equal(target.apiBase, "https://login.example.com:8443");
    assert.equal(target.hostHeader, "login.example.com:8443");
  });

  for (const [name, url] of [
    ["missing", undefined],
    ["empty", ""],
    ["plain http", "http://login.example.com"],
    ["not a URL", "login.example.com"],
    ["with a path", "https://login.example.com/ui/console"],
    ["with a query", "https://login.example.com/?a=1"],
    ["with credentials", "https://user:pw@login.example.com"],
  ] as const) {
    it(`refuses a ZITADEL_URL that is ${name}`, () => {
      assert.throws(
        () => resolveZitadelTarget({ ...external, ZITADEL_URL: url }, false),
        ZitadelTargetError,
      );
    });
  }

  it("does not repeat credentials from the URL in the message", () => {
    assert.throws(
      () =>
        resolveZitadelTarget(
          { ...external, ZITADEL_URL: "https://user:pw@login.example.com" },
          false,
        ),
      (e: Error) => !e.message.includes("pw"),
    );
  });
});

describe("resolveZitadelTarget: switches", () => {
  it("treats an empty value as not set", () => {
    const target = resolveZitadelTarget(
      { ZITADEL_DEPLOYMENT: "", BOOTSTRAP_DEMO_USERS: " " },
      false,
    );
    assert.equal(target.deployment, "local");
    assert.equal(target.demoUsers, true);
  });

  it("lets BOOTSTRAP_DEMO_USERS override the default both ways", () => {
    assert.equal(
      resolveZitadelTarget({ BOOTSTRAP_DEMO_USERS: "false" }, false).demoUsers,
      false,
    );
    assert.equal(
      resolveZitadelTarget({ ...external, BOOTSTRAP_DEMO_USERS: "true" }, false)
        .demoUsers,
      true,
    );
  });

  it("creates no demo users in production unless asked", () => {
    const production = { NODE_ENV: "production" };
    assert.equal(resolveZitadelTarget(production, true).demoUsers, false);
    assert.equal(
      resolveZitadelTarget(
        { ...production, BOOTSTRAP_DEMO_USERS: "true" },
        true,
      ).demoUsers,
      true,
    );
    assert.equal(
      resolveZitadelTarget({ NODE_ENV: "development" }, true).demoUsers,
      true,
    );
  });

  it("refuses unknown values", () => {
    assert.throws(
      () => resolveZitadelTarget({ ZITADEL_DEPLOYMENT: "cloud" }, false),
      /ZITADEL_DEPLOYMENT/,
    );
    assert.throws(
      () => resolveZitadelTarget({ BOOTSTRAP_DEMO_USERS: "no" }, false),
      /BOOTSTRAP_DEMO_USERS/,
    );
  });
});

describe("assertIssuer", () => {
  it("accepts the same address", () => {
    assert.doesNotThrow(() =>
      assertIssuer(
        { issuer: "https://login.example.com" },
        "https://login.example.com",
      ),
    );
  });

  it("refuses another issuer, or none", () => {
    for (const body of [
      { issuer: "https://other.example.com" },
      {},
      null,
      "x",
    ]) {
      assert.throws(
        () => assertIssuer(body, "https://login.example.com"),
        ZitadelTargetError,
      );
    }
  });
});

describe("signInUris", () => {
  it("always registers localhost for the local Zitadel, plus APP_URL", () => {
    assert.deepEqual(signInUris("local", "https://app.example.com"), {
      redirectUris: [
        "http://localhost:3001/auth/callback",
        "http://localhost:3000/auth/callback",
        "https://app.example.com/auth/callback",
      ],
      postLogoutRedirectUris: [
        "http://localhost:3001",
        "http://localhost:3001/login",
        "http://localhost:3000",
        "https://app.example.com",
        "https://app.example.com/login",
      ],
    });
  });

  it("registers only the real app address on an external Zitadel", () => {
    assert.deepEqual(signInUris("external", "https://app.example.com/"), {
      redirectUris: ["https://app.example.com/auth/callback"],
      postLogoutRedirectUris: [
        "https://app.example.com",
        "https://app.example.com/login",
      ],
    });
  });

  it("falls back to localhost on an external Zitadel without an app address", () => {
    assert.deepEqual(signInUris("external", undefined).redirectUris, [
      "http://localhost:3001/auth/callback",
      "http://localhost:3000/auth/callback",
    ]);
  });
});
