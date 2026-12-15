import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { run, type Deps } from "../demo-instance-standup.js";
import type { ZitadelCall } from "./demo-instance-standup.js";

const KEY_DETAILS = Buffer.from(
  JSON.stringify({
    type: "serviceaccount",
    keyId: "k1",
    key: "-----BEGIN RSA PRIVATE KEY-----\\nabc\\n-----END RSA PRIVATE KEY-----\\n",
    userId: "svc-1",
  }),
).toString("base64");

interface Harness {
  deps: Deps;
  out: string[];
  err: string[];
  minted: number;
  calls: Array<{ path: string; body: unknown }>;
}

/** A fake Zitadel with an OpenWind project, no operator and no provisioning account yet (unless told otherwise). */
function harness(
  opts: { operatorExists?: boolean; provisioningExists?: boolean } = {},
): Harness {
  const h: Harness = {
    out: [],
    err: [],
    minted: 0,
    calls: [],
    deps: undefined as unknown as Deps,
  };
  const call: ZitadelCall = (path, _token, options = {}) => {
    h.calls.push({ path, body: options.body });
    if (path === "/management/v1/projects/_search")
      return Promise.resolve({ result: [{ id: "p1", name: "OpenWind" }] });
    if (path === "/management/v1/users/_search") {
      const q = options.body as {
        queries: Array<{ userNameQuery: { userName: string } }>;
      };
      const name = q.queries[0]?.userNameQuery.userName;
      const exists =
        name === "ow-provisioning"
          ? opts.provisioningExists
          : opts.operatorExists;
      return Promise.resolve({
        result: exists
          ? [{ id: name === "ow-provisioning" ? "svc-1" : "u9" }]
          : [],
      });
    }
    if (path === "/management/v1/users/human/_import")
      return Promise.resolve({ userId: "u1" });
    if (path === "/management/v1/users/machine")
      return Promise.resolve({ userId: "svc-1" });
    if (path.endsWith("/keys"))
      return Promise.resolve({ keyDetails: KEY_DETAILS });
    return Promise.resolve({});
  };
  h.deps = {
    mintToken: () => {
      h.minted += 1;
      return "pat";
    },
    makeCall: () => call,
    out: (l) => h.out.push(l),
    err: (l) => h.err.push(l),
  };
  return h;
}

let dir: string;
const savedEnv = { ...process.env };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "standup-"));
  writeFileSync(join(dir, "docker-compose.yml"), "services: {}\n");
  delete process.env.COMPOSE_FILE;
  delete process.env.NODE_ENV;
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  process.env = { ...savedEnv };
});

describe("run: every guard fires before the token is minted or anything is written", () => {
  const refused = async (
    argv: string[],
    pattern: RegExp,
    h = harness(),
  ): Promise<void> => {
    const code = await run(argv, dir, h.deps);
    assert.equal(code, 1);
    assert.match(h.err.join("\n"), pattern);
    assert.equal(h.minted, 0, "the token must not be minted");
    assert.equal(h.calls.length, 0, "nothing may be sent to Zitadel");
    assert.equal(existsSync(join(dir, "docker-compose.override.yml")), false);
  };

  it("a non-local issuer, including URL tricks that look local", async () => {
    for (const issuer of [
      "https://auth.example.com",
      "http://localhost@evil.com",
      "http://localhost:8080@evil.com",
      "http://evil.com#@localhost",
      "http://localhost.:8080",
      "http://localhost.evil.test",
      "http://0.0.0.0:8080",
      "http://127.0.0.2:8080",
      "http://[::ffff:127.0.0.1]:8080",
      "http://zitadel:8080",
    ]) {
      await refused(["--issuer", issuer], /Refusing to run against/);
    }
  });

  it("NODE_ENV=production in the shell", async () => {
    process.env.NODE_ENV = "production";
    await refused([], /NODE_ENV=production/);
  });

  it("NODE_ENV=production in .env.local, which is where the backend reads it", async () => {
    writeFileSync(join(dir, ".env.local"), "FOO=1\nNODE_ENV=production\n");
    await refused([], /\.env\.local sets NODE_ENV=production/);
  });

  it("a production compose file in COMPOSE_FILE", async () => {
    process.env.COMPOSE_FILE = "docker-compose.yml:docker-compose.prod.yml";
    await refused([], /production compose file/);
  });

  it("an operator name that is the provisioning account, or not a plain user name", async () => {
    await refused(
      ["--operator", "ow-provisioning"],
      /cannot be ow-provisioning/,
    );
    await refused(["--operator", "a@b.c"], /not a valid operator/);
    await refused(["--operator", "x"], /not a valid operator/);
  });

  it("a directory that is not an OpenWind checkout", async () => {
    rmSync(join(dir, "docker-compose.yml"));
    await refused([], /no docker-compose\.yml/);
  });

  it("an override file the script did not write, unless --force", async () => {
    writeFileSync(join(dir, "docker-compose.override.yml"), "services: {}\n");
    const h = harness();
    const code = await run([], dir, h.deps);
    assert.equal(code, 1);
    assert.match(h.err.join("\n"), /was not written by this script/);
    assert.equal(h.minted, 0);
    assert.equal(
      readFileSync(join(dir, "docker-compose.override.yml"), "utf8"),
      "services: {}\n",
    );
  });

  it("an override that is a symbolic link", async () => {
    writeFileSync(join(dir, "elsewhere.yml"), "x");
    symlinkSync(
      join(dir, "elsewhere.yml"),
      join(dir, "docker-compose.override.yml"),
    );
    const h = harness();
    assert.equal(await run(["--force"], dir, h.deps), 1);
    assert.match(h.err.join("\n"), /symbolic link/);
    assert.equal(h.minted, 0);
  });
});

describe("run: a first run, then a second", () => {
  it("writes a 0600 override with the key, prints the operator password once and never the key", async () => {
    const h = harness();
    assert.equal(await run([], dir, h.deps), 0);
    const file = join(dir, "docker-compose.override.yml");
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(existsSync(`${file}.tmp`), false);
    const text = readFileSync(file, "utf8");
    assert.match(text, /PLATFORM_ADMIN_MFA_DEV_BYPASS: "true"/);
    assert.match(text, /ZITADEL_PROVISIONING_SERVICE_ACCOUNT_KEY: '/);
    const printed = h.out.join("\n");
    assert.match(printed, /operator password \(shown once\): \S+/);
    assert.equal(printed.includes("PRIVATE KEY"), false);
    assert.equal(printed.includes("keyId"), false);
    assert.equal(h.minted, 1);
  });

  it("gives the operator only the platform_admin role", async () => {
    const h = harness();
    await run([], dir, h.deps);
    const grant = h.calls.find(
      (c) => c.path === "/management/v1/users/u1/grants",
    );
    assert.deepEqual((grant?.body as { roleKeys: string[] }).roleKeys, [
      "platform_admin",
    ]);
  });

  it("prints the password before a later step can fail, so it is never lost", async () => {
    const h = harness();
    const original = h.deps.makeCall("http://localhost:8080");
    h.deps.makeCall = () => (path, token, options) =>
      path === "/management/v1/users/machine"
        ? Promise.reject(new Error("HTTP 500 boom"))
        : original(path, token, options);
    assert.equal(await run([], dir, h.deps), 1);
    assert.match(h.out.join("\n"), /operator password \(shown once\)/);
  });

  it("a second run reuses everything, keeps the key and prints no password", async () => {
    await run([], dir, harness().deps);
    const file = join(dir, "docker-compose.override.yml");
    const before = readFileSync(file, "utf8");

    const again = harness({ operatorExists: true, provisioningExists: true });
    assert.equal(await run([], dir, again.deps), 0);
    assert.equal(readFileSync(file, "utf8"), before);
    assert.equal(again.out.join("\n").includes("shown once"), false);
    assert.match(again.out.join("\n"), /key kept/);
    assert.ok(!again.calls.some((c) => c.path.endsWith("/keys")));
  });

  it("--force on a file it did not write keeps a copy of it", async () => {
    const file = join(dir, "docker-compose.override.yml");
    writeFileSync(file, "services:\n  mine: {}\n");
    assert.equal(await run(["--force"], dir, harness().deps), 0);
    assert.equal(
      readFileSync(`${file}.bak`, "utf8"),
      "services:\n  mine: {}\n",
    );
    assert.match(readFileSync(file, "utf8"), /demo-instance-standup managed/);
  });
});
