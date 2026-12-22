#!/usr/bin/env node
// mock-issuer.mjs — a stand-in for Zitadel for LOAD TESTS ONLY: it signs one token per tenant id and
// serves the public key at /oauth/v2/keys, so a throwaway API process can verify them.
//
// Point the API at it with ZITADEL_URL=http://127.0.0.1:<port> (and ZITADEL_AUDIENCE=<audience>,
// DEV_TENANT_ID unset, NODE_ENV not production). The API then takes each request's tenant from the
// token's org claim, so N tokens are N real tenants. A production API would never trust this issuer
// (its ZITADEL_URL is the real one), and the key exists only in this process's memory.
//
// Usage:
//   node scripts/load-test/mock-issuer.mjs --tenants tenants.txt --out tokens.txt \
//     [--port 8099] [--audience platform-api] [--roles admin,agent] [--hours 4]
// Writes one token per line to --out (same order as --tenants), then serves until killed.

import { createServer } from "node:http";
import { createSign, generateKeyPairSync, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const ROLES_CLAIM = "urn:zitadel:iam:org:project:roles";
const ORG_ID_CLAIM = "urn:zitadel:iam:user:resourceowner:id";

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const tenantsFile = arg("tenants");
const outFile = arg("out");
if (!tenantsFile || !outFile) {
  console.error(
    "usage: mock-issuer.mjs --tenants <file of tenant ids> --out <token file> [--port 8099] [--audience platform-api] [--roles admin,agent] [--hours 4]",
  );
  process.exit(2);
}
const port = Number.parseInt(arg("port", "8099"), 10);
const audience = arg("audience", "platform-api");
const roles = arg("roles", "admin,agent").split(",").filter(Boolean);
const hours = Number.parseFloat(arg("hours", "4"));
const issuer = `http://127.0.0.1:${port}`;

const tenantIds = readFileSync(tenantsFile, "utf8")
  .split("\n")
  .map((l) => l.trim())
  .filter(Boolean);
if (tenantIds.length === 0) {
  console.error(`no tenant ids in ${tenantsFile}`);
  process.exit(2);
}

const { publicKey, privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const kid = randomUUID();
const jwk = {
  ...publicKey.export({ format: "jwk" }),
  kid,
  alg: "RS256",
  use: "sig",
};

const b64 = (value) =>
  Buffer.from(
    typeof value === "string" ? value : JSON.stringify(value),
  ).toString("base64url");

function mint(tenantId, n) {
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: "RS256", typ: "JWT", kid });
  const body = b64({
    iss: issuer,
    aud: [audience],
    sub: `loadtest-user-${n}`,
    iat: now,
    exp: now + Math.round(hours * 3600),
    name: `Load Test ${n}`,
    email: `loadtest-${n}@example.test`,
    [ORG_ID_CLAIM]: tenantId,
    [ROLES_CLAIM]: Object.fromEntries(
      roles.map((r) => [r, { [tenantId]: "loadtest" }]),
    ),
  });
  const signature = createSign("RSA-SHA256")
    .update(`${head}.${body}`)
    .sign(privateKey)
    .toString("base64url");
  return `${head}.${body}.${signature}`;
}

writeFileSync(
  outFile,
  tenantIds.map((id, i) => mint(id, i + 1)).join("\n") + "\n",
  { mode: 0o600 },
);

createServer((req, res) => {
  if (req.url === "/oauth/v2/keys") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ keys: [jwk] }));
    return;
  }
  res.writeHead(404).end();
}).listen(port, "127.0.0.1", () => {
  console.error(
    `mock issuer on ${issuer}: ${tenantIds.length} tokens in ${outFile}, valid ${hours} h, audience ${audience}, roles ${roles.join(",")}`,
  );
});
