/**
 * Runs the real bootstrap.ts against a fake Zitadel (#1764): a copy in a temporary folder, so .env.local of this
 * checkout is never read or written, with `docker` and `pnpm` replaced by programs that do nothing.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:https";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { throwawayCert } from "./test-certificate.js";

const LIB = dirname(fileURLToPath(import.meta.url));
const TSX = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
const SETUP_TOKEN = "setup-token-for-the-fake-server";

interface Call {
  method: string;
  path: string;
  auth: string | undefined;
  body: unknown;
}

let dir: string;
let server: Server;
let url: string;
let calls: Call[];
let issuer: string;
let projectExists: boolean;

/** The fake's answers: everything can be created, and nothing exists yet unless projectExists. */
function answer(method: string, path: string): [number, unknown] {
  if (path === "/.well-known/openid-configuration") return [200, { issuer }];
  if (path === "/auth/v1/users/me") return [200, { user: { id: "bot-1" } }];
  if (path === "/management/v1/users/bot-1/keys") {
    const key = JSON.stringify({ keyId: "k", key: "fake", userId: "bot-1" });
    return [
      200,
      { keyId: "k", keyDetails: Buffer.from(key).toString("base64") },
    ];
  }
  if (projectExists && path === "/management/v1/projects/_search") {
    return [
      200,
      { result: [{ id: "p-1", name: "OpenWind", projectRoleAssertion: true }] },
    ];
  }
  if (path.endsWith("/_search")) return [200, { result: [] }];
  if (path === "/management/v1/projects") return [200, { id: "p-1" }];
  if (path === "/management/v1/users/human") return [200, { userId: "u-1" }];
  if (path.endsWith("/apps/oidc")) {
    return [200, { appId: "a-1", clientId: "web-client" }];
  }
  if (path.endsWith("/apps/api")) {
    return [200, { clientId: "api-client", clientSecret: "api-made-up" }];
  }
  return [method === "GET" ? 404 : 200, {}];
}

async function runBootstrap(
  env: Record<string, string>,
  envLocal = "",
): Promise<{ code: number | null; out: string; envLocal: string }> {
  writeFileSync(join(dir, ".env.local"), envLocal);
  const child = spawn(
    process.execPath,
    ["--import", TSX, join(dir, "scripts", "bootstrap.ts")],
    {
      cwd: dir,
      env: {
        PATH: [join(dir, "bin"), dirname(process.execPath)].join(delimiter),
        // Windows needs these to start a shell.
        ...(process.env["SystemRoot"]
          ? {
              SystemRoot: process.env["SystemRoot"],
              ComSpec: process.env["ComSpec"],
              PATHEXT: process.env["PATHEXT"],
            }
          : { PATH: `${join(dir, "bin")}:/usr/bin:/bin` }),
        TMPDIR: dir,
        TEMP: dir,
        TMP: dir,
        RUNNING_IN_DOCKER: "true",
        NODE_EXTRA_CA_CERTS: join(dir, "cert.pem"),
        ...env,
      },
    },
  );
  let out = "";
  child.stdout.on("data", (c: Buffer) => (out += c.toString()));
  child.stderr.on("data", (c: Buffer) => (out += c.toString()));
  const code = await new Promise<number | null>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", resolve);
  });
  return { code, out, envLocal: readFileSync(join(dir, ".env.local"), "utf8") };
}

function external(extra: Record<string, string> = {}): Record<string, string> {
  return {
    ZITADEL_DEPLOYMENT: "external",
    ZITADEL_URL: url,
    ZITADEL_SETUP_PAT: SETUP_TOKEN,
    APP_URL: "https://app.example.com",
    ...extra,
  };
}

function changes(): Call[] {
  return calls.filter(
    (c) => c.method !== "GET" && !c.path.endsWith("/_search"),
  );
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "bootstrap-external-"));
  mkdirSync(join(dir, "scripts", "lib"), { recursive: true });
  mkdirSync(join(dir, "packages", "db"), { recursive: true });
  mkdirSync(join(dir, "bin"));
  writeFileSync(join(dir, "package.json"), '{"type":"module"}');
  cpSync(join(LIB, "..", "bootstrap.ts"), join(dir, "scripts", "bootstrap.ts"));
  for (const f of readdirSync(LIB)) {
    if (f.endsWith(".ts") && !f.endsWith(".test.ts")) {
      cpSync(join(LIB, f), join(dir, "scripts", "lib", f));
    }
  }
  for (const name of ["docker", "pnpm"]) {
    writeFileSync(join(dir, "bin", name), "#!/bin/sh\nexit 0\n");
    chmodSync(join(dir, "bin", name), 0o755);
    writeFileSync(join(dir, "bin", `${name}.cmd`), "@exit /b 0\r\n");
  }

  const { key, cert } = throwawayCert({ dns: "localhost" });
  writeFileSync(join(dir, "cert.pem"), cert);
  server = createServer({ key, cert }, (req, res) => {
    let raw = "";
    req.on("data", (c: Buffer) => (raw += c.toString()));
    req.on("end", () => {
      const path = req.url ?? "";
      let body: unknown = raw;
      try {
        body = JSON.parse(raw);
      } catch {
        // not JSON: kept as text
      }
      calls.push({
        method: req.method ?? "",
        path,
        auth: req.headers.authorization,
        body,
      });
      const [status, reply] = answer(req.method ?? "", path);
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(reply));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  url = `https://localhost:${(server.address() as AddressInfo).port}`;
});

after(() => {
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  calls = [];
  issuer = url;
  projectExists = false;
});

describe("bootstrap with an external Zitadel", () => {
  it("sets up the project and apps, and leaves people and policies alone", async () => {
    const run = await runBootstrap(external());
    assert.equal(run.code, 0, run.out);

    const paths = changes().map((c) => `${c.method} ${c.path}`);
    assert.ok(paths.includes("POST /management/v1/projects"));
    assert.ok(paths.includes("POST /management/v1/projects/p-1/apps/oidc"));
    assert.ok(paths.includes("POST /management/v1/projects/p-1/apps/api"));
    assert.ok(paths.includes("POST /management/v1/users/bot-1/keys"));
    assert.deepEqual(
      paths.filter((p) => /users\/human|grants|password|polic/.test(p)),
      [],
    );

    const project = calls.find((c) => c.path === "/management/v1/projects");
    // Only people who were given a role may sign in: this Zitadel can hold many who were not.
    assert.equal(
      (project?.body as { projectRoleCheck: boolean }).projectRoleCheck,
      true,
    );

    const app = calls.find((c) => c.path.endsWith("/apps/oidc"))?.body;
    assert.deepEqual((app as { redirectUris: string[] }).redirectUris, [
      "https://app.example.com/auth/callback",
    ]);

    assert.match(run.envLocal, new RegExp(`^ZITADEL_ISSUER=${url}$`, "m"));
    assert.match(run.envLocal, /^ZITADEL_AUDIENCE=p-1$/m);
    assert.match(run.envLocal, /^ZITADEL_DEPLOYMENT=external$/m);
    assert.match(run.envLocal, /^ZITADEL_OIDC_CLIENT_ID=web-client$/m);
    assert.match(run.envLocal, /^ZITADEL_KEY_JSON=.+$/m);

    assert.match(run.out, /No demo users were created/);
    assert.doesNotMatch(run.out, /OpenWind1234|owZitadelAdmin/);
    assert.ok(!`${run.out}${run.envLocal}`.includes(SETUP_TOKEN));
    assert.ok(!run.out.includes("api-made-up"));
  });

  it("changes nothing in an OpenWind project that another install made", async () => {
    projectExists = true;
    // The value .env.example ships, so not an id this checkout saved.
    const run = await runBootstrap(
      external(),
      "ZITADEL_AUDIENCE=platform-api\n",
    );
    assert.equal(run.code, 1);
    assert.match(run.out, /ZITADEL_AUDIENCE=p-1/);
    // The key for the token's own user comes first; nothing in the project is touched.
    assert.deepEqual(
      changes().map((c) => `${c.method} ${c.path}`),
      ["POST /management/v1/users/bot-1/keys"],
    );
  });

  it("continues with the project this checkout set up before", async () => {
    projectExists = true;
    const run = await runBootstrap(external(), "ZITADEL_AUDIENCE=p-1\n");
    assert.equal(run.code, 0, run.out);
    assert.ok(
      changes().some((c) => c.path === "/management/v1/projects/p-1/apps/oidc"),
    );
  });

  it("creates demo users only when asked, with a warning", async () => {
    const run = await runBootstrap(external({ BOOTSTRAP_DEMO_USERS: "true" }));
    assert.equal(run.code, 0, run.out);
    assert.equal(
      changes().filter((c) => c.path === "/management/v1/users/human").length,
      10,
    );
    assert.match(run.out, /password that is public/);
  });

  it("takes the settings from .env.local when the environment has empty ones", async () => {
    const run = await runBootstrap(
      { ...external(), ZITADEL_DEPLOYMENT: "", ZITADEL_URL: "" },
      `ZITADEL_DEPLOYMENT=external\nZITADEL_URL=${url}\n`,
    );
    assert.equal(run.code, 0, run.out);
    assert.ok(changes().length > 0);
  });

  it("sends no credential to a server that names another issuer", async () => {
    issuer = "https://other.example.com";
    const run = await runBootstrap(external());
    assert.equal(run.code, 1);
    assert.match(run.out, /issuer/);
    assert.deepEqual(changes(), []);
    assert.ok(calls.every((c) => c.auth === undefined));
  });

  it("stops before any call when ZITADEL_URL is not https", async () => {
    const run = await runBootstrap(
      external({ ZITADEL_URL: url.replace("https:", "http:") }),
    );
    assert.equal(run.code, 1);
    assert.match(run.out, /ZITADEL_URL/);
    assert.deepEqual(calls, []);
  });

  it("explains how to get a token when there is none", async () => {
    const run = await runBootstrap(external({ ZITADEL_SETUP_PAT: "" }));
    assert.equal(run.code, 1);
    assert.match(run.out, /service user/);
    assert.deepEqual(changes(), []);
  });
});
