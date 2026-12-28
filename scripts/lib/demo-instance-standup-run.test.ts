import assert from "node:assert/strict";
import {
  chmodSync,
  closeSync,
  fstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { run, type Deps } from "../demo-instance-standup.js";
import { OVERRIDE_MARK, type ZitadelCall } from "./demo-instance-standup.js";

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
  opts: {
    operatorExists?: boolean;
    provisioningExists?: boolean;
    /** Whether Zitadel still has key k1 (the one the override file carries). Default true. */
    keyOnZitadel?: boolean;
    /** Ids of other valid keys the provisioning account has. */
    otherKeys?: string[];
  } = {},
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
    if (path.endsWith("/keys/_search")) {
      const ids = [
        ...(opts.provisioningExists && opts.keyOnZitadel !== false
          ? ["k1"]
          : []),
        ...(opts.otherKeys ?? []),
      ];
      return Promise.resolve({ result: ids.map((id) => ({ id })) });
    }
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
    dockerEndpoint: () => "unix:///var/run/docker.sock",
    composeConfig: () => LOCAL_COMPOSE,
    out: (l) => h.out.push(l),
    err: (l) => h.err.push(l),
  };
  return h;
}

/** What a laptop stack's .env.local says about Zitadel. */
const LOCAL_ENV = [
  "NODE_ENV=local",
  "ZITADEL_URL=http://zitadel:8080",
  "ZITADEL_ISSUER=http://localhost:8080",
  "VITE_ZITADEL_ISSUER=http://localhost:8080",
  "",
].join("\n");

/** The file's text, or null when it is not there: one read, no separate existence check to race with. */
function textOrNull(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** What `docker compose config` resolves on a laptop stack (only the parts the guard reads). */
const LOCAL_COMPOSE = {
  services: {
    "ow-backend": {
      environment: {
        NODE_ENV: "local",
        ZITADEL_ISSUER: "http://localhost:8080",
        ZITADEL_JWKS_URL: "http://host.docker.internal:8080/oauth/v2/keys",
        ZITADEL_INTROSPECTION_URL:
          "http://host.docker.internal:8080/oauth/v2/introspect",
      },
    },
  },
};

// Windows has no O_NOFOLLOW, so the script cannot refuse a link there, and no Unix permission bits.
const windows = process.platform === "win32";
const needsNoFollow = {
  skip: windows ? "Windows has no O_NOFOLLOW" : false,
};
const needsFileModes = {
  skip: windows ? "Windows has no Unix file modes" : false,
};

let dir: string;
const savedEnv = { ...process.env };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "standup-"));
  writeFileSync(join(dir, "docker-compose.yml"), "services: {}\n");
  writeFileSync(join(dir, ".env.local"), LOCAL_ENV);
  for (const name of [
    "COMPOSE_FILE",
    "NODE_ENV",
    "DOCKER_HOST",
    "ZITADEL_URL",
    "ZITADEL_ISSUER",
    "ZITADEL_INTROSPECTION_URL",
    "VITE_ZITADEL_ISSUER",
  ]) {
    delete process.env[name];
  }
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
    assert.equal(textOrNull(join(dir, "docker-compose.override.yml")), null);
    assert.equal(textOrNull(join(dir, ".env.local.tmp")), null);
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

  it("the reviewer's scenario: a local --issuer but a real Zitadel in .env.local, with NODE_ENV not production (#1370 M1)", async () => {
    writeFileSync(
      join(dir, ".env.local"),
      "NODE_ENV=development\nZITADEL_URL=https://id.example.com\nZITADEL_ISSUER=http://localhost:8080\n",
    );
    await refused(
      [],
      /ZITADEL_URL in \.env\.local points at "id\.example\.com"/,
    );
  });

  it("any Zitadel setting in .env.local or the shell that is not on this machine or its Docker network", async () => {
    for (const line of [
      "ZITADEL_ISSUER=https://id.example.com",
      "ZITADEL_INTROSPECTION_URL=https://id.example.com/oauth/v2/introspect",
      "VITE_ZITADEL_ISSUER=https://id.example.com",
      "ZITADEL_URL=http://10.0.0.5:8080",
    ]) {
      writeFileSync(join(dir, ".env.local"), `${LOCAL_ENV}${line}\n`);
      await refused([], /Refusing to run: .* points at/);
    }
    writeFileSync(join(dir, ".env.local"), LOCAL_ENV);
    process.env.ZITADEL_URL = "https://id.example.com";
    await refused([], /ZITADEL_URL in the shell points at/);
  });

  it("no .env.local at all, because then nothing can be verified", async () => {
    rmSync(join(dir, ".env.local"));
    await refused([], /No \.env\.local/);
  });

  it("a real Zitadel that only Compose knows about: the files say local, the resolved configuration does not (#1370 M1, .env)", async () => {
    const h = harness();
    h.deps.composeConfig = () => ({
      services: {
        "ow-backend": {
          environment: {
            ZITADEL_ISSUER: "http://localhost:8080",
            ZITADEL_JWKS_URL: "https://id.example.com/oauth/v2/keys",
          },
        },
      },
    });
    await refused([], /ZITADEL_JWKS_URL .* "id\.example\.com"/, h);
  });

  it("a Compose configuration that cannot be read, or has no backend: refused, not trusted", async () => {
    const unreadable = harness();
    unreadable.deps.composeConfig = () => {
      throw new Error("Could not read the effective compose configuration");
    };
    await refused(
      [],
      /Could not read the effective compose configuration/,
      unreadable,
    );
    const noBackend = harness();
    noBackend.deps.composeConfig = () => ({ services: {} });
    await refused([], /no ow-backend/, noBackend);
  });

  it("a real Zitadel set in .env, which is where Compose reads ${ZITADEL_URL} from", async () => {
    writeFileSync(join(dir, ".env"), "ZITADEL_URL=https://id.example.com\n");
    await refused([], /ZITADEL_URL in \.env points at "id\.example\.com"/);
  });

  it("NODE_ENV=production in .env", async () => {
    writeFileSync(join(dir, ".env"), "NODE_ENV=production\n");
    await refused([], /\.env sets NODE_ENV=production/);
  });

  it("a shell ZITADEL_ISSUER that is not --issuer's origin, even when the file agrees with it (G4)", async () => {
    process.env.ZITADEL_ISSUER = "http://localhost:9999";
    await refused([], /not the stack's ZITADEL_ISSUER/);
  });

  it("an --issuer that is not the stack's own ZITADEL_ISSUER", async () => {
    await refused(
      ["--issuer", "http://localhost:9999"],
      /not the stack's ZITADEL_ISSUER/,
    );
  });

  it("a Docker that is not on this machine: DOCKER_HOST or the current context", async () => {
    process.env.DOCKER_HOST = "tcp://10.0.0.5:2375";
    await refused([], /DOCKER_HOST is "tcp:\/\/10\.0\.0\.5:2375"/);
    delete process.env.DOCKER_HOST;
    const h = harness();
    h.deps.dockerEndpoint = () => "ssh://deploy@build.example.com";
    await refused([], /docker context is "ssh:\/\//, h);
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

  it(
    "a .env.local that is a symbolic link, because writing it would replace the link",
    needsNoFollow,
    async () => {
      const target = join(dir, "shared.env");
      writeFileSync(target, LOCAL_ENV);
      rmSync(join(dir, ".env.local"));
      symlinkSync(target, join(dir, ".env.local"));
      await refused([], /symbolic link/);
      assert.equal(readFileSync(target, "utf8"), LOCAL_ENV);
    },
  );

  it("an override that is a symbolic link", needsNoFollow, async () => {
    writeFileSync(join(dir, "elsewhere.yml"), "x");
    symlinkSync(
      join(dir, "elsewhere.yml"),
      join(dir, "docker-compose.override.yml"),
    );
    const h = harness();
    assert.equal(await run([], dir, h.deps), 1);
    assert.match(h.err.join("\n"), /symbolic link/);
    assert.equal(h.minted, 0);
    assert.equal(textOrNull(join(dir, ".env.local")), LOCAL_ENV);
  });
});

describe("run: a first run, then a second", () => {
  it(
    "keeps the mode .env.local already has, so a container user that reads it through a bind mount still can",
    needsFileModes,
    async () => {
      for (const mode of [0o600, 0o644]) {
        chmodSync(join(dir, ".env.local"), mode);
        assert.equal(await run([], dir, harness().deps), 0);
        const fd = openSync(join(dir, ".env.local"), "r");
        try {
          assert.equal(fstatSync(fd).mode & 0o777, mode);
        } finally {
          closeSync(fd);
        }
      }
    },
  );

  it("does not write when .env.local changed while the script was running, and says so", async () => {
    const h = harness();
    const edited = `${LOCAL_ENV}A_LINE_ADDED_MEANWHILE=1\n`;
    h.deps.mintToken = () => {
      h.minted += 1;
      writeFileSync(join(dir, ".env.local"), edited);
      return "pat";
    };
    assert.equal(await run([], dir, h.deps), 1);
    assert.match(h.err.join("\n"), /changed while this script was running/);
    assert.equal(textOrNull(join(dir, ".env.local")), edited);
  });

  it("warns, naming the settings, when an override it did not write would take priority over .env.local", async () => {
    writeFileSync(
      join(dir, "docker-compose.override.yml"),
      'services:\n  ow-backend:\n    environment:\n      PLATFORM_ADMIN_MFA_DEV_BYPASS: "false"\n',
    );
    const h = harness();
    assert.equal(await run([], dir, h.deps), 0);
    assert.match(
      h.out.join("\n"),
      /sets PLATFORM_ADMIN_MFA_DEV_BYPASS\. Compose gives it priority/,
    );
  });

  it("does not delete an override that only quotes the marker below its first line", async () => {
    const file = join(dir, "docker-compose.override.yml");
    const text = `services:\n  mine: {}\n# demo-instance-standup managed\n`;
    writeFileSync(file, text);
    assert.equal(await run([], dir, harness().deps), 0);
    assert.equal(readFileSync(file, "utf8"), text);
  });

  it("writes the key and the bypass into .env.local, keeps its other lines, and writes no override file", async () => {
    chmodSync(join(dir, ".env.local"), 0o600);
    const h = harness();
    assert.equal(await run([], dir, h.deps), 0);
    const file = join(dir, ".env.local");
    assert.equal(textOrNull(`${file}.tmp`), null);
    assert.equal(textOrNull(join(dir, "docker-compose.override.yml")), null);
    // One open for both the mode and the text, so the file cannot change between looking at it and reading it.
    const fd = openSync(file, "r");
    let mode: number;
    let text: string;
    try {
      mode = fstatSync(fd).mode & 0o777;
      text = readFileSync(fd, "utf8");
    } finally {
      closeSync(fd);
    }
    if (!windows) assert.equal(mode, 0o600);
    assert.equal(
      text,
      `${LOCAL_ENV}ZITADEL_PROVISIONING_KEY_JSON=${KEY_DETAILS}\nPLATFORM_ADMIN_MFA_DEV_BYPASS=true\n`,
    );
    const printed = h.out.join("\n");
    assert.match(printed, /operator password \(shown once\): \S+/);
    assert.equal(printed.includes("PRIVATE KEY"), false);
    assert.equal(printed.includes("keyId"), false);
    assert.equal(printed.includes(KEY_DETAILS), false);
    assert.equal(h.minted, 1);
  });

  it("leaves .env.local exactly as it was when a later step fails", async () => {
    const h = harness();
    const original = h.deps.makeCall("http://localhost:8080");
    h.deps.makeCall = () => (path, token, options) =>
      path === "/management/v1/users/machine"
        ? Promise.reject(new Error("HTTP 500 boom"))
        : original(path, token, options);
    assert.equal(await run([], dir, h.deps), 1);
    assert.equal(textOrNull(join(dir, ".env.local")), LOCAL_ENV);
  });

  it("replaces an older bypass or key line instead of adding a second, and drops a raw-JSON key that would shadow the new one", async () => {
    writeFileSync(
      join(dir, ".env.local"),
      `${LOCAL_ENV}PLATFORM_ADMIN_MFA_DEV_BYPASS=false\nZITADEL_PROVISIONING_SERVICE_ACCOUNT_KEY={"stale":true}\n`,
    );
    assert.equal(await run([], dir, harness().deps), 0);
    const text = readFileSync(join(dir, ".env.local"), "utf8");
    assert.equal(text.match(/^PLATFORM_ADMIN_MFA_DEV_BYPASS=/gm)?.length, 1);
    assert.match(text, /^PLATFORM_ADMIN_MFA_DEV_BYPASS=true$/m);
    assert.equal(text.includes("stale"), false);
    assert.equal(
      text.includes("ZITADEL_PROVISIONING_SERVICE_ACCOUNT_KEY"),
      false,
    );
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

  it("accepts the Docker-network and host-alias names a laptop stack really uses", async () => {
    for (const url of [
      "http://zitadel:8080",
      "http://host.docker.internal:8080",
      "http://localhost:8080",
    ]) {
      writeFileSync(
        join(dir, ".env.local"),
        `ZITADEL_URL=${url}\nZITADEL_ISSUER=http://localhost:8080\n`,
      );
      rmSync(join(dir, "docker-compose.override.yml"), { force: true });
      assert.equal(await run([], dir, harness().deps), 0, url);
    }
  });

  it("replaces a kept key that Zitadel no longer has, and says so (#1370 G2)", async () => {
    await run([], dir, harness().deps);
    const again = harness({
      operatorExists: true,
      provisioningExists: true,
      keyOnZitadel: false,
    });
    assert.equal(await run([], dir, again.deps), 0);
    assert.match(again.out.join("\n"), /key created/);
    assert.ok(again.calls.some((c) => c.path.endsWith("/keys")));
  });

  it("names other valid keys the provisioning account has, and removes none (#1370 G3)", async () => {
    await run([], dir, harness().deps);
    const again = harness({
      operatorExists: true,
      provisioningExists: true,
      otherKeys: ["old-1", "old-2"],
    });
    assert.equal(await run([], dir, again.deps), 0);
    assert.match(
      again.out.join("\n"),
      /2 other valid key\(s\) \(old-1, old-2\)/,
    );
    assert.ok(!again.calls.some((c) => c.path.includes("/keys/old-")));
  });

  it("a second run reuses everything, keeps the key and prints no password", async () => {
    await run([], dir, harness().deps);
    const file = join(dir, ".env.local");
    const before = readFileSync(file, "utf8");

    const again = harness({ operatorExists: true, provisioningExists: true });
    assert.equal(await run([], dir, again.deps), 0);
    assert.equal(readFileSync(file, "utf8"), before);
    assert.equal(again.out.join("\n").includes("shown once"), false);
    assert.match(again.out.join("\n"), /key kept/);
    assert.ok(!again.calls.some((c) => c.path.endsWith("/keys")));
  });

  it("leaves an override file it did not write alone, and says it is not needed", async () => {
    const file = join(dir, "docker-compose.override.yml");
    writeFileSync(file, "services:\n  mine: {}\n");
    const h = harness();
    assert.equal(await run([], dir, h.deps), 0);
    assert.equal(readFileSync(file, "utf8"), "services:\n  mine: {}\n");
    assert.equal(textOrNull(`${file}.bak`), null);
    assert.match(h.out.join("\n"), /was not written by this script/);
  });

  describe("an override file an earlier version wrote", () => {
    const OLD_KEY = JSON.parse(
      Buffer.from(KEY_DETAILS, "base64").toString("utf8"),
    ) as Record<string, string>;
    const OLD_OVERRIDE = [
      OVERRIDE_MARK,
      "services:",
      "  ow-backend:",
      "    environment:",
      '      PLATFORM_ADMIN_MFA_DEV_BYPASS: "true"',
      "  ow-worker:",
      "    environment:",
      `      ZITADEL_PROVISIONING_SERVICE_ACCOUNT_KEY: '${JSON.stringify(OLD_KEY)}'`,
      "",
    ].join("\n");

    it("keeps its key while Zitadel still has it, moves it into .env.local, and removes the override", async () => {
      const file = join(dir, "docker-compose.override.yml");
      writeFileSync(file, OLD_OVERRIDE);
      const h = harness({ operatorExists: true, provisioningExists: true });
      assert.equal(await run([], dir, h.deps), 0);
      assert.match(h.out.join("\n"), /key kept/);
      assert.ok(!h.calls.some((c) => c.path.endsWith("/keys")));
      assert.match(
        readFileSync(join(dir, ".env.local"), "utf8"),
        new RegExp(`^ZITADEL_PROVISIONING_KEY_JSON=${KEY_DETAILS}$`, "m"),
      );
      assert.equal(textOrNull(file), null);
      assert.match(h.out.join("\n"), /removed the old/);
    });

    it("is left in place when the run fails before .env.local is written", async () => {
      const file = join(dir, "docker-compose.override.yml");
      writeFileSync(file, OLD_OVERRIDE);
      const h = harness({ operatorExists: true, provisioningExists: true });
      h.deps.makeCall = () => () => Promise.reject(new Error("HTTP 500 boom"));
      assert.equal(await run([], dir, h.deps), 1);
      assert.equal(readFileSync(file, "utf8"), OLD_OVERRIDE);
      assert.equal(textOrNull(join(dir, ".env.local")), LOCAL_ENV);
    });
  });
});
