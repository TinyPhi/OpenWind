#!/usr/bin/env tsx
/**
 * bootstrap.ts — one-command developer setup for OpenWind
 *
 * Steps:
 *   1.  Preflight — node / pnpm / docker version checks
 *   2.  Environment — copy .env.example → .env.local (if missing)
 *   3.  Infrastructure — docker compose up -d
 *   4.  Health — wait for Postgres, Zitadel, and OpenBao
 *   5.  Dependencies — pnpm install
 *   6.  Database — migrate + base seed
 *   7.  Auth — Zitadel project, OIDC app, roles  (one manual PAT step)
 *   8.  Demo users — admin@openwind.local + user@openwind.local (BOOTSTRAP_DEMO_USERS)
 *   9.  Templates — seed module registry so all templates appear on the Templates page
 *  10.  Summary — all URLs and credentials printed
 *
 * Run:
 *   pnpm bootstrap
 *   # or directly:
 *   npx tsx scripts/bootstrap.ts
 *
 * The Zitadel introspection client secret is generated once and then kept.
 * To replace it on purpose:
 *   pnpm bootstrap --rotate-introspection-secret
 *
 * An existing Zitadel, such as Zitadel Cloud, instead of the local one (docs/identity-options.md):
 *   ZITADEL_DEPLOYMENT=external and ZITADEL_URL=https://...
 *
 * Production (NODE_ENV=production, ADR-023): .env.local is never written. Any
 * secret this run creates goes to a new 0600 JSON file named by
 * BOOTSTRAP_SECRETS_OUT (required — bootstrap stops before touching Zitadel
 * without it). Load that file into OpenBao, then delete it.
 */

import { execSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, copyFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createSign } from "node:crypto";
import { ensureUserProjectRoles } from "./lib/zitadel-user-grants.js";
import { createZitadelCall, zitadelHttp } from "./lib/zitadel-http.js";
import {
  isNoChangeError,
  planOidcAppUpdate,
  planProjectUpdate,
  type JsonObject,
} from "./lib/zitadel-config.js";
import {
  ROTATE_INTROSPECTION_FLAG,
  BootstrapSecretsError,
  SecretsFile,
  assertSecretsFileAvailable,
  hasRealSecret,
  resolveSecretsDestination,
  splitProducedVars,
  secretsDirPermissionWarning,
  assertZitadelCredentialsAvailable,
} from "./lib/bootstrap-secrets.js";
import {
  ensureIntrospectionApp,
  INTROSPECTION_APP_NAME,
} from "./lib/zitadel-introspection-app.js";
import {
  ZitadelTargetError,
  assertIssuer,
  resolveZitadelTarget,
  signInUris,
  type ZitadelTarget,
} from "./lib/zitadel-target.js";

// ── Constants ─────────────────────────────────────────────────────────────────

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ENV_FILE = join(ROOT, ".env.local");
const ENV_EXAMPLE = join(ROOT, ".env.example");
const IN_DOCKER = process.env["RUNNING_IN_DOCKER"] === "true";
const TOTAL_STEPS = 10;
const ROTATE_INTROSPECTION_SECRET = process.argv
  .slice(2)
  .includes(ROTATE_INTROSPECTION_FLAG);

// Production secrets sink (ADR-023) — set in main() before any change is made.
// null means "not production": secrets go to .env.local exactly as before.
let secretsFile: SecretsFile | null = null;

// Demo credentials (printed in summary, committed to docs — dev only)
const DEMO_ADMIN_EMAIL = "owAdmin@openwind.local";
const DEMO_USER_EMAIL = "owUser@openwind.local";
const DEMO_PASSWORD = "OpenWind1234!";

// ── Formatting ────────────────────────────────────────────────────────────────

const GREEN = "\x1b[32m";
const YELLOW = "\x1b[33m";
const RED = "\x1b[31m";
const CYAN = "\x1b[36m";
const BOLD = "\x1b[1m";
const DIM = "\x1b[2m";
const RESET = "\x1b[0m";

function step(n: number, msg: string): void {
  console.log(
    `\n${BOLD}${CYAN}[${n}/${TOTAL_STEPS}]${RESET} ${BOLD}${msg}${RESET}`,
  );
}

function ok(msg: string): void {
  console.log(`  ${GREEN}✓${RESET}  ${msg}`);
}

function warn(msg: string): void {
  console.log(`  ${YELLOW}⚠${RESET}  ${msg}`);
}

function info(msg: string): void {
  console.log(`  ${DIM}→${RESET}  ${msg}`);
}

function fail(msg: string): never {
  console.error(`\n  ${RED}✗${RESET}  ${BOLD}${msg}${RESET}\n`);
  process.exit(1);
}

function banner(): void {
  console.log(`
${BOLD}${CYAN}  ___                 _    _ _         _   ${RESET}
${BOLD}${CYAN} / _ \\ _ __  ___ _ _| |  | | |_ _ __ __| |  ${RESET}
${BOLD}${CYAN}| (_) | '_ \\/ -_) ' \\ |/\\| | | ' \\/ _\` |  ${RESET}
${BOLD}${CYAN} \\___/| .__/\\___|_||_\\_/  \\_|_|_||_\\__,_|  ${RESET}
${BOLD}${CYAN}      |_|                                   ${RESET}

  ${BOLD}Developer Bootstrap${RESET} — one command to a fully running system
  ${DIM}This will take 2–5 minutes on first run.${RESET}
`);
}

// ── Shell helpers ─────────────────────────────────────────────────────────────

function run(
  cmd: string,
  opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): void {
  const result = spawnSync(cmd, {
    shell: true,
    cwd: opts.cwd ?? ROOT,
    stdio: "inherit",
    env: { ...process.env, ...opts.env },
  });
  if ((result.status ?? 1) !== 0) {
    fail(`Command failed: ${cmd}`);
  }
}

function runCapture(cmd: string): string {
  try {
    return execSync(cmd, { encoding: "utf8", cwd: ROOT }).trim();
  } catch {
    return "";
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ── Service health polling ────────────────────────────────────────────────────

async function waitForHttp(
  url: string,
  label: string,
  maxAttempts = 60,
  intervalMs = 3000,
): Promise<void> {
  for (let i = 1; i <= maxAttempts; i++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(4000) });
      if (res.status < 500) {
        ok(`${label} is ready`);
        return;
      }
    } catch {
      // not ready yet — suppress
    }
    if (i % 5 === 0) {
      info(
        `Still waiting for ${label}… (${Math.round((i * intervalMs) / 1000)}s)`,
      );
    }
    await sleep(intervalMs);
  }
  fail(
    `${label} did not become healthy after ${Math.round((maxAttempts * intervalMs) / 1000)}s.\nCheck logs: docker logs ${label.toLowerCase()}`,
  );
}

async function waitForPostgres(
  maxAttempts = 30,
  intervalMs = 3000,
): Promise<void> {
  for (let i = 1; i <= maxAttempts; i++) {
    const out = runCapture(
      `docker compose exec -T postgres pg_isready -U platform -d platform`,
    );
    if (out.includes("accepting connections")) {
      ok("Postgres is ready");
      return;
    }
    if (i % 5 === 0)
      info(
        `Still waiting for Postgres… (${Math.round((i * intervalMs) / 1000)}s)`,
      );
    await sleep(intervalMs);
  }
  fail("Postgres did not become ready. Check: docker compose logs postgres");
}

// ── .env.local helpers ────────────────────────────────────────────────────────

function readEnvLocal(): Map<string, string> {
  if (!existsSync(ENV_FILE)) return new Map();
  return new Map(
    readFileSync(ENV_FILE, "utf8")
      .split("\n")
      .filter((l) => l.includes("=") && !l.trimStart().startsWith("#"))
      .map((l) => {
        const idx = l.indexOf("=");
        return [l.slice(0, idx).trim(), l.slice(idx + 1).trim()] as [
          string,
          string,
        ];
      }),
  );
}

function writeEnvVars(vars: Record<string, string>): void {
  const existing = readEnvLocal();
  for (const [k, v] of Object.entries(vars)) {
    if (!(v ?? "").startsWith("<existing")) existing.set(k, v ?? "");
  }
  const header = [
    "# Generated / managed by scripts/bootstrap.ts",
    `# Last updated: ${new Date().toISOString()}`,
    "",
  ].join("\n");
  const body = [...existing.entries()].map(([k, v]) => `${k}=${v}`).join("\n");
  writeFileSync(ENV_FILE, `${header}${body}\n`, "utf8");
}

/**
 * Save vars bootstrap produced. Outside production this is writeEnvVars. In
 * production, everything it produced goes to the BOOTSTRAP_SECRETS_OUT file
 * (mode 0600): new secrets and the non-secret config alike, so no value is
 * ever printed even if one were misclassified. Only key names are logged.
 */
function saveProducedVars(vars: Record<string, string>): void {
  if (!secretsFile) {
    writeEnvVars(vars);
    return;
  }
  const { secrets, config } = splitProducedVars(vars);
  const written = secretsFile.write({ ...config, ...secrets });
  if (written.length > 0) {
    ok(
      `Wrote ${written.join(", ")} to the BOOTSTRAP_SECRETS_OUT file (values not shown)`,
    );
  }
}

// ── Which Zitadel ─────────────────────────────────────────────────────────────

/** From the environment, or from .env.local when it is not set there (never in production). */
function readSetting(key: string): string | undefined {
  const fromEnv = process.env[key]?.trim();
  if (fromEnv || process.env["NODE_ENV"] === "production") return fromEnv;
  return readEnvLocal().get(key);
}

function resolveTarget(): ZitadelTarget {
  try {
    return resolveZitadelTarget(
      {
        // Named one by one: the result is printed, so it must not be built from the whole environment.
        ZITADEL_EXTERNAL_DOMAIN: process.env["ZITADEL_EXTERNAL_DOMAIN"],
        ZITADEL_HOST_PORT: process.env["ZITADEL_HOST_PORT"],
        ZITADEL_EXTERNALSECURE: process.env["ZITADEL_EXTERNALSECURE"],
        ZITADEL_BOOTSTRAP_URL: process.env["ZITADEL_BOOTSTRAP_URL"],
        ZITADEL_DEPLOYMENT: readSetting("ZITADEL_DEPLOYMENT"),
        ZITADEL_URL: readSetting("ZITADEL_URL"),
        BOOTSTRAP_DEMO_USERS: readSetting("BOOTSTRAP_DEMO_USERS"),
        NODE_ENV: process.env["NODE_ENV"],
      },
      IN_DOCKER,
    );
  } catch (e) {
    if (e instanceof ZitadelTargetError) fail(e.message);
    throw e;
  }
}

const TARGET = resolveTarget();
const EXTERNAL = TARGET.deployment === "external";
const ZITADEL_BASE = TARGET.apiBase;
// docker-compose.yml builds the backend's Zitadel addresses from the shell or .env, not from .env.local.
if (EXTERNAL) process.env["ZITADEL_URL"] = TARGET.browserUrl;
const ZITADEL_BROWSER_URL = TARGET.browserUrl;

/** An external Zitadel is already up: a few tries, then stop. No credential is sent before this passes. */
async function checkExternalZitadel(): Promise<void> {
  for (let i = 1; i <= 5; i++) {
    let text: string | null = null;
    try {
      const res = await zitadelHttp(
        "GET",
        TARGET.healthUrl,
        TARGET.hostHeader,
        {},
      );
      if (res.status === 200) text = res.text;
    } catch {
      // not reachable yet: tried again below
    }
    if (text !== null) {
      let body: unknown = null;
      try {
        body = JSON.parse(text);
      } catch {
        // not Zitadel: assertIssuer refuses null
      }
      try {
        assertIssuer(body, TARGET.browserUrl);
      } catch (e) {
        if (e instanceof ZitadelTargetError) fail(e.message);
        throw e;
      }
      ok(`Zitadel answers at ${TARGET.browserUrl}`);
      return;
    }
    if (i < 5) await sleep(3000);
  }
  fail(
    `Could not reach Zitadel at ${TARGET.browserUrl}. Check ZITADEL_URL and the network.`,
  );
}

// ── Zitadel API helper ────────────────────────────────────────────────────────
// Node.js fetch treats `Host` as a forbidden header and ignores it — the URL
// hostname always becomes the Host header. We use node:http(s) directly so we can
// connect to http://zitadel:8080 (internal Docker name) while sending
// Host: localhost (the EXTERNALDOMAIN Zitadel's instance is registered for).

const httpPost = (
  url: string,
  hostOverride: string,
  headers: Record<string, string>,
  body: string,
): Promise<{ status: number; text: string }> =>
  zitadelHttp("POST", url, hostOverride, headers, body);

const httpGet = (
  url: string,
  hostOverride: string,
  headers: Record<string, string>,
): Promise<{ status: number; text: string }> =>
  zitadelHttp("GET", url, hostOverride, headers);

const zCall = createZitadelCall(ZITADEL_BASE, TARGET.hostHeader);

// ── JWT Profile Grant (authNexus pattern) ────────────────────────────────────
// Once ZITADEL_KEY_JSON is in .env.local, bootstrap is fully headless — no PAT.

interface ZitadelKeyJson {
  type: string;
  keyId: string;
  key: string; // RSA private key PEM
  userId: string;
}

function signJwt(
  payload: Record<string, unknown>,
  privateKeyPem: string,
  keyId: string,
): string {
  const b64url = (obj: unknown) =>
    Buffer.from(JSON.stringify(obj)).toString("base64url");
  const header = b64url({ alg: "RS256", typ: "JWT", kid: keyId });
  const body = b64url(payload);
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${body}`);
  return `${header}.${body}.${signer.sign(privateKeyPem, "base64url")}`;
}

async function discoverIssuer(): Promise<string> {
  // Hit the OIDC discovery endpoint to get the exact issuer URL Zitadel expects
  // as the JWT audience — avoids port mismatch between internal (8080) and external (443).
  try {
    const res = await httpGet(
      `${ZITADEL_BASE}/.well-known/openid-configuration`,
      TARGET.hostHeader,
      {},
    );
    if (res.status === 200) {
      const data = JSON.parse(res.text) as { issuer: string };
      if (data.issuer) return data.issuer;
    }
  } catch {
    // fall back to ZITADEL_BASE
  }
  return ZITADEL_BASE;
}

async function getTokenFromKeyJson(keyJson: ZitadelKeyJson): Promise<string> {
  const issuer = await discoverIssuer();
  const now = Math.floor(Date.now() / 1000);
  const jwt = signJwt(
    {
      iss: keyJson.userId,
      sub: keyJson.userId,
      aud: [issuer],
      iat: now,
      exp: now + 60,
    },
    keyJson.key,
    keyJson.keyId,
  );
  const result = await httpPost(
    `${ZITADEL_BASE}/oauth/v2/token`,
    TARGET.hostHeader,
    { "Content-Type": "application/x-www-form-urlencoded" },
    new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      scope: "openid urn:zitadel:iam:org:project:id:zitadel:aud",
      assertion: jwt,
    }).toString(),
  );
  if (result.status < 200 || result.status >= 300) {
    throw new Error(
      `JWT token exchange failed ${result.status}: ${result.text.replaceAll(jwt, "[redacted]")}`,
    );
  }
  const data = JSON.parse(result.text) as { access_token: string };
  return data.access_token;
}

function readKeyJsonFromEnv(): ZitadelKeyJson | null {
  // Production has no .env.local to read; the key arrives via the environment.
  const raw =
    readEnvLocal().get("ZITADEL_KEY_JSON") ||
    (secretsFile ? process.env["ZITADEL_KEY_JSON"] : undefined);
  if (!raw) return null;
  try {
    return JSON.parse(
      Buffer.from(raw, "base64").toString("utf8"),
    ) as ZitadelKeyJson;
  } catch {
    return null;
  }
}

/** Whose key is saved: the setup script's bot, or on an external Zitadel the token's own user. */
async function findKeyOwner(token: string): Promise<string | undefined> {
  if (EXTERNAL) {
    const me = (await zCall("/auth/v1/users/me", token)) as {
      user?: { id?: string };
    };
    return me.user?.id;
  }
  const search = (await zCall("/management/v1/users/_search", token, {
    method: "POST",
    body: {
      queries: [
        {
          userNameQuery: {
            userName: "openwind-api-bot",
            method: "TEXT_QUERY_METHOD_EQUALS",
          },
        },
      ],
    },
  })) as { result?: Array<{ id: string }> };

  return search.result?.[0]?.id;
}

async function generateAndSaveKeyJson(token: string): Promise<void> {
  const userId = await findKeyOwner(token);
  if (!userId) {
    warn(
      EXTERNAL
        ? "Could not find the user ZITADEL_SETUP_PAT belongs to — skipping key JSON generation"
        : "Could not find openwind-api-bot machine user — skipping key JSON generation",
    );
    return;
  }

  const keyRes = (await zCall(`/management/v1/users/${userId}/keys`, token, {
    method: "POST",
    body: { type: "KEY_TYPE_JSON", expirationDate: "2035-01-01T00:00:00Z" },
  })) as { keyId: string; keyDetails: string };

  // keyDetails is base64-encoded JSON — re-encode the raw JSON for our env var
  const keyJsonStr = Buffer.from(keyRes.keyDetails, "base64").toString("utf8");
  saveProducedVars({
    ZITADEL_KEY_JSON: Buffer.from(keyJsonStr).toString("base64"),
    // ZITADEL_SERVICE_ACCOUNT_KEY is the raw JSON string read by the API server
    // (zitadel-management.ts) for live user/role queries at runtime.
    ZITADEL_SERVICE_ACCOUNT_KEY: keyJsonStr,
  });
  if (!secretsFile) {
    ok("ZITADEL_KEY_JSON + ZITADEL_SERVICE_ACCOUNT_KEY saved to .env.local");
  }
  keyWorks = true;
}

// True once this run signed in with the saved key or saved a new one.
let keyWorks = false;

/**
 * The token can do everything its service user can, and the saved key replaces it. Called only after the project was
 * accepted: Zitadel shows a token once, so a refused run must not lose it.
 */
function forgetSetupToken(): void {
  if (!EXTERNAL || secretsFile || !keyWorks) return;
  if (!readEnvLocal().get("ZITADEL_SETUP_PAT")) return;
  writeEnvVars({ ZITADEL_SETUP_PAT: "" });
  ok(
    "Removed ZITADEL_SETUP_PAT from .env.local: the saved key replaces it. Delete the token in the Zitadel console too",
  );
}

async function getAdminToken(): Promise<string> {
  // Fast path — saved key from a previous run (stored in .env.local after first setup)
  const keyJson = readKeyJsonFromEnv();
  if (keyJson) {
    try {
      const token = await getTokenFromKeyJson(keyJson);
      ok("Authenticated via saved JWT key — fully headless");
      keyWorks = true;
      return token;
    } catch (e) {
      if (secretsFile) {
        warn(
          `Saved key auth failed (${String(e)}) — remove the stale ZITADEL_KEY_JSON from OpenBao`,
        );
      } else if (EXTERNAL) {
        // Kept: a network fault looks the same, and only the operator can provide a new token.
        warn(`Saved key auth failed (${String(e)})`);
      } else {
        warn(`Saved key auth failed (${String(e)}) — clearing stale key`);
        writeEnvVars({ ZITADEL_KEY_JSON: "" });
      }
    }
  }

  // First-run path — setup.sh / setup.bat generate the PAT (ow-zita-setup container) and pass it in
  // as ZITADEL_SETUP_PAT.
  const setupPat = process.env["ZITADEL_SETUP_PAT"]?.trim();
  if (setupPat && setupPat.length > 20) {
    // Before the key is made, so that a refused run leaves nothing behind in the operator's Zitadel.
    if (EXTERNAL) assertProjectUsable(await findProject(setupPat));
    ok(
      "Using PAT from ZITADEL_SETUP_PAT — generating key JSON for future headless runs...",
    );
    try {
      await generateAndSaveKeyJson(setupPat);
    } catch (e) {
      warn(
        `Could not save key JSON (${String(e)}) — this run will succeed but next run may need a new PAT`,
      );
    }
    return setupPat;
  }

  if (EXTERNAL) {
    fail(`No working Zitadel credentials found for ${TARGET.browserUrl}.

  In the Zitadel console, create a service user that is an organisation owner, create a
  personal access token for it with a short expiry, and run setup again with it in the
  ZITADEL_SETUP_PAT environment variable. It is needed once: setup then saves a key.`);
  }

  fail(`No Zitadel credentials found.

  Run the setup script in the OpenWind folder. It starts Zitadel, generates a
  token and runs this step with it:

    ${CYAN}setup.bat${RESET}          (Windows)
    ${CYAN}./setup.sh${RESET}         (Linux / Mac)

  If you already have a Zitadel admin token, set it as ZITADEL_SETUP_PAT in your
  shell instead and run the command below. In a new terminal, first set
  COMPOSE_PROJECT_NAME to the name the setup script printed.

    ${CYAN}docker compose --profile bootstrap run --rm bootstrap${RESET}
`);
}

// ── Zitadel setup (mirrors setup-dev-auth.ts but returns projectId) ───────────

const PROJECT_NAME = "OpenWind";

type ZitadelProject = { id: string; name: string } & JsonObject;

async function findProject(token: string): Promise<ZitadelProject | undefined> {
  const res = (await zCall("/management/v1/projects/_search", token, {
    method: "POST",
    body: {
      queries: [
        {
          nameQuery: { name: PROJECT_NAME, method: "TEXT_QUERY_METHOD_EQUALS" },
        },
      ],
    },
  })) as { result?: ZitadelProject[] };
  return res.result?.find((p) => p.name === PROJECT_NAME);
}

/** Stops when an external Zitadel's existing project is not ours, or would let people without a role sign in. */
function assertProjectUsable(project: ZitadelProject | undefined): void {
  if (!project) return;
  // An external Zitadel can already serve another OpenWind. Taking over its project would replace its introspection
  // secret and add this checkout's addresses to its sign-in, so only a project named by the operator is continued.
  if (readSetting("ZITADEL_AUDIENCE") !== project.id) {
    fail(`This Zitadel organisation already has a project named "${PROJECT_NAME}" (id ${project.id}), and this setup did not create it.
  Nothing was changed. Continuing would replace the introspection secret of the OpenWind that uses it.

  If it belongs to this install, set ZITADEL_AUDIENCE=${project.id} and run setup again.
  If it belongs to another OpenWind, use a different Zitadel organisation for this one.`);
  }
  // Zitadel leaves a setting out of its answer when it is off.
  if (project["projectRoleCheck"] !== true) {
    fail(`The role check of the project "${PROJECT_NAME}" (id ${project.id}) is off, so anyone with an account in this Zitadel could sign in.
  Nothing was changed.

  In the Zitadel console, open the project, turn on "Only authorized users can authenticate"
  (projectRoleCheck), and run setup again. People who use OpenWind then need a role on this project.`);
  }
}

async function runZitadelSetup(
  pat: string,
): Promise<{ projectId: string; oidcClientId: string }> {
  const APP_NAME = "openwind-api";
  const TOKEN_EXPIRY = 15 * 60;

  // 1. Project
  const existingProject = await findProject(pat);
  // Again here, because a run with a saved key has not been checked yet.
  if (EXTERNAL) assertProjectUsable(existingProject);
  let projectId = existingProject?.id ?? null;

  if (projectId && existingProject) {
    ok(`Project "${PROJECT_NAME}" already exists`);
    // Roles won't appear in the JWT without projectRoleAssertion. Change only that: a role or grant check an
    // operator turned on in the console stays on.
    const projectUpdate = planProjectUpdate(existingProject, PROJECT_NAME);
    if (projectUpdate) {
      try {
        await zCall(`/management/v1/projects/${projectId}`, pat, {
          method: "PUT",
          body: projectUpdate.body,
        });
        ok(
          `Project "${PROJECT_NAME}" updated: ${projectUpdate.changes.join("; ")}`,
        );
      } catch (e) {
        if (isNoChangeError(e)) {
          ok(`Project "${PROJECT_NAME}" is already up to date`);
        } else {
          warn(
            `Could not update project "${PROJECT_NAME}": ${String(e).slice(0, 300)}`,
          );
        }
      }
    }
  } else {
    const created = (await zCall("/management/v1/projects", pat, {
      method: "POST",
      body: {
        name: PROJECT_NAME,
        projectRoleAssertion: true,
        // On an external Zitadel, only people who were given an OpenWind role may sign in: it can hold many others.
        projectRoleCheck: EXTERNAL,
        hasProjectCheck: false,
      },
    })) as { id: string };
    projectId = created.id;
    ok(`Created project "${PROJECT_NAME}"`);
    // Saved now, not at the end: after a failed run, the next one must know that this project is its own.
    if (EXTERNAL) saveProducedVars({ ZITADEL_AUDIENCE: projectId });
  }

  forgetSetupToken();

  // 2. Roles: platform roles, plus the department roles that gate the
  // vendor-approval module's review stages (docs/specs/vendor-approval.md).
  // Department roles are held alongside "agent", never on their own.
  const roles: Array<{ key: string; displayName: string; group: string }> = [
    { key: "admin", displayName: "Admin", group: "platform" },
    { key: "agent", displayName: "Agent", group: "platform" },
    { key: "user", displayName: "User", group: "platform" },
    { key: "it_security", displayName: "IT Security", group: "department" },
    { key: "legal", displayName: "Legal", group: "department" },
    {
      key: "finance_approver",
      displayName: "Finance Approver",
      group: "department",
    },
  ];
  for (const { key: role, displayName, group } of roles) {
    try {
      await zCall(`/management/v1/projects/${projectId}/roles`, pat, {
        method: "POST",
        body: { roleKey: role, displayName, group },
      });
      ok(`Created role "${role}"`);
    } catch (e) {
      const msg = String(e);
      if (msg.includes("409") || msg.toLowerCase().includes("already exist")) {
        ok(`Role "${role}" already exists`);
      } else {
        warn(`Could not create role "${role}": ${msg}`);
      }
    }
  }

  // 3. OIDC app
  const appSearch = (await zCall(
    `/management/v1/projects/${projectId}/apps/_search`,
    pat,
    {
      method: "POST",
      body: {
        queries: [
          { nameQuery: { name: APP_NAME, method: "TEXT_QUERY_METHOD_EQUALS" } },
        ],
      },
    },
  )) as {
    result?: Array<{
      id: string;
      name: string;
      oidcConfig?: { clientId: string } & JsonObject;
    }>;
  };

  const existingApp = appSearch.result?.find((a) => a.name === APP_NAME);
  let oidcClientId: string;
  let oidcClientSecret: string;

  // Include APP_URL / CORS_ORIGIN in redirect URIs when set.
  // APP_URL is the new base var; CORS_ORIGIN is the legacy alias — check both.
  const appUrl = EXTERNAL
    ? readSetting("APP_URL") || readSetting("CORS_ORIGIN")
    : process.env["APP_URL"] || process.env["CORS_ORIGIN"];
  const oidcPayload = {
    ...signInUris(TARGET.deployment, appUrl),
    responseTypes: ["OIDC_RESPONSE_TYPE_CODE"],
    grantTypes: [
      "OIDC_GRANT_TYPE_AUTHORIZATION_CODE",
      "OIDC_GRANT_TYPE_REFRESH_TOKEN",
    ],
    appType: "OIDC_APP_TYPE_WEB",
    authMethodType: "OIDC_AUTH_METHOD_TYPE_NONE",
    accessTokenType: "OIDC_TOKEN_TYPE_JWT",
    accessTokenRoleAssertion: true,
    idTokenRoleAssertion: true,
    idTokenUserinfoAssertion: true,
    accessTokenLifetime: `${TOKEN_EXPIRY}s`,
    idTokenLifetime: `${TOKEN_EXPIRY}s`,
  };

  if (existingApp?.oidcConfig?.clientId) {
    oidcClientId = existingApp.oidcConfig.clientId;
    oidcClientSecret = "<existing>";
    ok(`OIDC app "${APP_NAME}" already exists`);
    // Add what bootstrap needs and keep the rest: a redirect address added in the console must survive a re-run, and
    // a re-run with an empty APP_URL must not shrink the list.
    const appUpdate = planOidcAppUpdate(existingApp.oidcConfig, oidcPayload);
    if (appUpdate) {
      try {
        await zCall(
          `/management/v1/projects/${projectId}/apps/${existingApp.id}/oidc_config`,
          pat,
          {
            method: "PUT",
            body: appUpdate.body,
          },
        );
        ok(`OIDC app "${APP_NAME}" updated: ${appUpdate.changes.join("; ")}`);
      } catch (e) {
        if (isNoChangeError(e)) {
          ok(`OIDC app "${APP_NAME}" is already up to date`);
        } else {
          warn(
            `Could not update OIDC app "${APP_NAME}": ${String(e).slice(0, 300)}`,
          );
        }
      }
    }
  } else {
    const created = (await zCall(
      `/management/v1/projects/${projectId}/apps/oidc`,
      pat,
      {
        method: "POST",
        body: { name: APP_NAME, ...oidcPayload },
      },
    )) as { appId: string; clientId: string; clientSecret?: string };
    oidcClientId = created.clientId;
    // Public/PKCE apps (authMethodType NONE, used here) have no client secret —
    // Zitadel omits the field entirely rather than returning an empty string.
    oidcClientSecret = created.clientSecret ?? "";
    ok(`Created OIDC app "${APP_NAME}"`);
  }

  // 4. Introspection credentials: an API application with basic auth (#1391). Zitadel v4 refuses a machine user's
  // secret on the introspection endpoint, so bootstrap no longer creates that machine user. A secret is only shown when
  // it is created or generated again (ADR-023 Decision 6), so a stored pair is kept while it is the application's.
  // "<existing>" leaves the stored id/secret pair untouched in writeEnvVars.
  let introspectionClientId = "<existing>";
  let introspectionClientSecret = "<existing>";
  const envSecret = process.env["ZITADEL_INTROSPECTION_CLIENT_SECRET"];
  // The id and the secret come from the same place, so a pair is never half from the environment and half from .env.local.
  const fromEnv = hasRealSecret(envSecret);
  try {
    const creds = await ensureIntrospectionApp(
      (method, path, body) => zCall(path, pat, { method, body }),
      projectId,
      {
        clientId: fromEnv
          ? process.env["ZITADEL_INTROSPECTION_CLIENT_ID"]
          : readEnvLocal().get("ZITADEL_INTROSPECTION_CLIENT_ID"),
        secret: fromEnv
          ? envSecret
          : readEnvLocal().get("ZITADEL_INTROSPECTION_CLIENT_SECRET"),
        rotate: ROTATE_INTROSPECTION_SECRET,
        production: secretsFile !== null,
      },
    );
    if (creds.action === "created" || creds.action === "regenerated") {
      introspectionClientId = creds.clientId;
      introspectionClientSecret = creds.clientSecret;
      // A secret is shown once: save it now, not at the end of the run, so a later step that fails cannot lose it.
      saveProducedVars({
        ZITADEL_INTROSPECTION_CLIENT_ID: creds.clientId,
        ZITADEL_INTROSPECTION_CLIENT_SECRET: creds.clientSecret,
      });
      ok(
        creds.action === "created"
          ? `Created API application "${INTROSPECTION_APP_NAME}" for token introspection (Zitadel can take a few seconds before it accepts it)`
          : `Generated a new secret for "${INTROSPECTION_APP_NAME}"`,
      );
    } else if (creds.action === "kept") {
      ok(
        `ZITADEL_INTROSPECTION_CLIENT_SECRET already set — keeping it (pass ${ROTATE_INTROSPECTION_FLAG} to rotate)`,
      );
    } else {
      warn(
        `ZITADEL_INTROSPECTION_CLIENT_SECRET is not in bootstrap's environment — leaving the application's current secret as is (pass ${ROTATE_INTROSPECTION_FLAG} to generate a new one)`,
      );
    }
  } catch (e) {
    warn(
      `Could not set up the introspection application (${String(e).slice(0, 300)}): admin-only routes will answer 401 until it exists`,
    );
  }

  // Steps 5 and 7 are for the instance setup created. An external one belongs to the operator: who is an admin and
  // how people sign in stay their choice.
  if (!EXTERNAL) {
    // 5. Grant admin role to root admin user
    const adminSearch = (await zCall("/management/v1/users/_search", pat, {
      method: "POST",
      body: {
        queries: [
          {
            userNameQuery: {
              userName: "owZitadelAdmin",
              method: "TEXT_QUERY_METHOD_EQUALS",
            },
          },
        ],
      },
    })) as { result?: Array<{ id: string }> };
    const rootAdminId = adminSearch.result?.[0]?.id;
    if (rootAdminId) {
      try {
        await zCall(`/management/v1/users/${rootAdminId}/grants`, pat, {
          method: "POST",
          body: { projectId, roleKeys: ["admin"] },
        });
        ok(`Granted "admin" role to owZitadelAdmin`);
      } catch (e) {
        if (
          !String(e).includes("409") &&
          !String(e).toLowerCase().includes("already exist")
        ) {
          warn(`Could not grant admin role to root admin: ${String(e)}`);
        } else {
          ok(`owZitadelAdmin already has "admin" role`);
        }
      }
    }

    // 7. Allow username-only login (no @domain suffix required)
    try {
      await zCall("/management/v1/policies/domain", pat, {
        method: "PUT",
        body: {
          userLoginMustBeDomain: false,
          validateOrgDomains: false,
          smtpSenderAddressMatchesInstanceDomain: false,
        },
      });
      ok(
        "Login policy updated — users can log in with username only (no @domain needed)",
      );
    } catch (e) {
      warn(
        `Could not update domain policy (a known problem, see #1391; sign-in by username already works on a stock instance): ${String(e).slice(0, 200)}`,
      );
    }
  }

  // 8. Write env vars
  // ZITADEL_ISSUER must be the browser-accessible URL (localhost), not the
  // internal Docker name — the frontend calls this from the user's browser.
  // VITE_ prefixed copies are needed because Vite only exposes VITE_* vars
  // to import.meta.env in the dev server.
  saveProducedVars({
    // Base URL vars — set these and the derived vars below are optional.
    ZITADEL_URL: ZITADEL_BROWSER_URL,
    // Keep explicit derived vars so existing setups that read them directly still work.
    ZITADEL_ISSUER: ZITADEL_BROWSER_URL,
    ZITADEL_AUDIENCE: projectId,
    ZITADEL_INTROSPECTION_URL: `${ZITADEL_BROWSER_URL}/oauth/v2/introspect`,
    ZITADEL_INTROSPECTION_CLIENT_ID: introspectionClientId,
    ZITADEL_INTROSPECTION_CLIENT_SECRET: introspectionClientSecret,
    ZITADEL_OIDC_CLIENT_ID: oidcClientId,
    ZITADEL_OIDC_CLIENT_SECRET: oidcClientSecret,
    VITE_ZITADEL_ISSUER: ZITADEL_BROWSER_URL,
    VITE_ZITADEL_OIDC_CLIENT_ID: oidcClientId,
  });

  // Remembered, so that a later run without the shell settings does not start a local Zitadel instead.
  if (!secretsFile && (EXTERNAL || readEnvLocal().has("ZITADEL_DEPLOYMENT"))) {
    writeEnvVars({ ZITADEL_DEPLOYMENT: TARGET.deployment });
  }

  return { projectId, oidcClientId };
}

// ── Zitadel demo user creation ────────────────────────────────────────────────

async function createDemoUser(
  pat: string,
  projectId: string,
  opts: {
    email: string;
    firstName: string;
    lastName: string;
    userName: string;
    roles: string[];
  },
): Promise<void> {
  // Check if user already exists
  const search = (await zCall("/management/v1/users/_search", pat, {
    method: "POST",
    body: {
      queries: [
        {
          emailQuery: {
            emailAddress: opts.email,
            method: "TEXT_QUERY_METHOD_EQUALS",
          },
        },
      ],
    },
  })) as { result?: Array<{ id: string }> };

  let userId = search.result?.[0]?.id ?? null;

  if (!userId) {
    // Create the human user.
    // The Management API v1 proto field is `initial_password` (→ `initialPassword` in JSON),
    // NOT a nested `password` object (that field doesn't exist on CreateHumanUser — sending
    // it is silently ignored, leaving the user with no password at all). Using the correct
    // field name creates the user in ACTIVE state immediately — no init-code activation
    // screen on first login.
    const created = (await zCall("/management/v1/users/human", pat, {
      method: "POST",
      body: {
        userName: opts.userName,
        profile: {
          firstName: opts.firstName,
          lastName: opts.lastName,
          displayName: `${opts.firstName} ${opts.lastName}`,
          preferredLanguage: "en",
        },
        email: {
          email: opts.email,
          isEmailVerified: true,
        },
        initialPassword: DEMO_PASSWORD,
      },
    })) as { userId: string };
    userId = created.userId;

    ok(`Created user ${opts.email}`);
  } else {
    ok(`User ${opts.email} already exists`);
  }

  // initialPassword still leaves passwordChangeRequired=true by default — explicitly
  // clear it via the dedicated Set Password endpoint so demo accounts don't hit a
  // forced "Change Password" screen on first login.
  try {
    await zCall(`/management/v1/users/${userId}/password`, pat, {
      method: "POST",
      body: { password: DEMO_PASSWORD, noChangeRequired: true },
    });
  } catch (e) {
    warn(
      `Could not clear passwordChangeRequired for ${opts.email}: ${String(e)}`,
    );
  }

  // Grant project roles
  const roleList = opts.roles.join(", ");
  try {
    const result = await ensureUserProjectRoles(
      zCall,
      pat,
      userId,
      projectId,
      opts.roles,
    );
    if (result.action === "updated") {
      ok(`  → updated roles "${result.roleKeys.join(", ")}"`);
    } else if (result.action === "unchanged") {
      ok(`  → roles "${roleList}" already granted`);
    } else {
      ok(`  → granted roles "${roleList}"`);
    }
  } catch (e) {
    warn(`  → could not grant roles "${roleList}": ${String(e)}`);
  }
}

async function createDemoUsers(
  authToken: string,
  projectId: string,
): Promise<void> {
  await createDemoUser(authToken, projectId, {
    email: DEMO_ADMIN_EMAIL,
    firstName: "Admin",
    lastName: "Demo",
    userName: "owAdmin",
    roles: ["admin"],
  });

  await createDemoUser(authToken, projectId, {
    email: DEMO_USER_EMAIL,
    firstName: "Portal",
    lastName: "User",
    userName: "owUser",
    roles: ["user"],
  });

  // Test users — 5 users with "user" role for development / demo purposes
  const TEST_USERS = [
    {
      firstName: "Alice",
      lastName: "Tester",
      userName: "testUser1",
      email: "testUser1@openwind.local",
    },
    {
      firstName: "Bob",
      lastName: "Tester",
      userName: "testUser2",
      email: "testUser2@openwind.local",
    },
    {
      firstName: "Carol",
      lastName: "Tester",
      userName: "testUser3",
      email: "testUser3@openwind.local",
    },
    {
      firstName: "David",
      lastName: "Tester",
      userName: "testUser4",
      email: "testUser4@openwind.local",
    },
    {
      firstName: "Eve",
      lastName: "Tester",
      userName: "testUser5",
      email: "testUser5@openwind.local",
    },
  ];

  for (const u of TEST_USERS) {
    await createDemoUser(authToken, projectId, { ...u, roles: ["user"] });
  }

  // Department approvers for the vendor-approval module — each holds "agent"
  // (required by the entity routes and admin-ui's agent views) plus one
  // department role that gates a single review stage.
  const APPROVERS = [
    {
      firstName: "Ivy",
      lastName: "Security",
      userName: "itSecurity",
      email: "itSecurity@openwind.local",
      roles: ["agent", "it_security"],
    },
    {
      firstName: "Leo",
      lastName: "Legal",
      userName: "legal",
      email: "legal@openwind.local",
      roles: ["agent", "legal"],
    },
    {
      firstName: "Fay",
      lastName: "Finance",
      userName: "financeApprover",
      email: "financeApprover@openwind.local",
      roles: ["agent", "finance_approver"],
    },
  ];

  for (const u of APPROVERS) {
    await createDemoUser(authToken, projectId, u);
  }
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  banner();

  // Resolved before anything else so a production run without
  // BOOTSTRAP_SECRETS_OUT stops before any Zitadel key or secret is created
  // or rotated.
  try {
    const dest = resolveSecretsDestination({
      NODE_ENV: process.env["NODE_ENV"],
      BOOTSTRAP_SECRETS_OUT: process.env["BOOTSTRAP_SECRETS_OUT"],
    });
    if (dest.kind === "secrets-file") {
      assertSecretsFileAvailable(dest.path);
      assertZitadelCredentialsAvailable({
        ZITADEL_KEY_JSON: process.env["ZITADEL_KEY_JSON"],
        ZITADEL_SETUP_PAT: process.env["ZITADEL_SETUP_PAT"],
      });
      const dirWarning = secretsDirPermissionWarning(dirname(dest.path));
      if (dirWarning) warn(dirWarning);
      secretsFile = new SecretsFile(dest.path);
      info(
        `Production mode — new secrets go to the BOOTSTRAP_SECRETS_OUT file; .env.local will not be written`,
      );
    }
  } catch (e) {
    if (e instanceof BootstrapSecretsError) fail(e.message);
    throw e;
  }

  // ── 1. Preflight ─────────────────────────────────────────────────────────────

  step(1, "Checking prerequisites");

  if (IN_DOCKER) {
    ok("Running inside Docker — skipping host prerequisite checks");
  } else {
    const nodeMajor = parseInt(process.versions.node.split(".")[0] ?? "0", 10);
    if (nodeMajor < 22) {
      fail(
        `Node.js 22+ required. Current: v${process.versions.node}.\nDownload from https://nodejs.org`,
      );
    }
    ok(`Node.js v${process.versions.node}`);

    const pnpmVer = runCapture("pnpm --version");
    if (!pnpmVer) fail("pnpm not found. Install: npm install -g pnpm");
    ok(`pnpm ${pnpmVer}`);

    const dockerRunning = runCapture(
      "docker info --format '{{.ServerVersion}}'",
    );
    if (!dockerRunning)
      fail("Docker is not running. Start Docker Desktop and re-run.");
    ok(`Docker ${dockerRunning}`);
  }

  // ── 2. Environment ────────────────────────────────────────────────────────────

  step(2, "Setting up environment");

  if (secretsFile) {
    ok("Production mode — not creating .env.local");
  } else if (IN_DOCKER) {
    ok("Running inside Docker — .env.local is mounted from host");
  } else if (!existsSync(ENV_FILE)) {
    if (!existsSync(ENV_EXAMPLE)) {
      fail(".env.example not found — are you in the OpenWind repository root?");
    }
    copyFileSync(ENV_EXAMPLE, ENV_FILE);
    ok("Created .env.local from .env.example");
  } else {
    ok(".env.local already exists — keeping existing values");
  }

  // ── 3. Infrastructure ─────────────────────────────────────────────────────────

  step(3, "Starting Docker services");

  if (IN_DOCKER) {
    ok("Running inside Docker — services are already up");
    info("Postgres, PgBouncer, Redis, Zitadel, API, Frontend");
  } else {
    run("docker compose up -d");
    ok("Docker services started");
    info("Postgres, PgBouncer, Redis, Zitadel, API, Frontend");
  }

  // ── 4. Health checks ──────────────────────────────────────────────────────────

  step(4, "Waiting for services to be healthy");

  if (!EXTERNAL) {
    info("This can take up to 60s on first boot while Zitadel initialises...");
  }

  if (IN_DOCKER) {
    ok(
      "Postgres is ready (pgbouncer healthcheck passed before bootstrap started)",
    );
  } else {
    await waitForPostgres();
  }
  if (EXTERNAL) {
    await checkExternalZitadel();
  } else {
    await waitForHttp(TARGET.healthUrl, "Zitadel", 80, 3000);

    info(`Zitadel bootstrap URL: ${ZITADEL_BASE}`);

    // Extra buffer for Zitadel internal startup (database migrations, admin user creation)
    info("Giving Zitadel 10s to complete internal setup...");
    await sleep(10_000);
  }

  // ── 5. Dependencies ───────────────────────────────────────────────────────────

  step(5, "Installing Node.js dependencies");
  if (IN_DOCKER) {
    ok("Running inside Docker — dependencies already installed in image");
  } else {
    run("pnpm install --frozen-lockfile");
    ok("All workspace packages installed");
  }

  // ── 6. Database ───────────────────────────────────────────────────────────────

  step(6, "Running database migrations and base seed");

  const dbEnv: NodeJS.ProcessEnv = { DOTENV_CONFIG_PATH: ".env.local" };
  if (IN_DOCKER && process.env["MIGRATION_DATABASE_URL"]) {
    dbEnv["MIGRATION_DATABASE_URL"] = process.env["MIGRATION_DATABASE_URL"];
  }
  // Run from within packages/db using pnpm exec so the local .bin/tsx is resolved.
  // This avoids turbo (whose workspace binary has the wrong platform binary on alpine).
  const dbPkgDir = join(ROOT, "packages", "db");
  run("pnpm exec tsx src/run-migrations.ts", { cwd: dbPkgDir, env: dbEnv });
  ok("Migrations applied (module catalog synced)");

  run("pnpm exec tsx src/seed.ts", { cwd: dbPkgDir, env: dbEnv });
  ok("Base data seeded (dev tenant, roles)");

  // ── 7. Auth setup ─────────────────────────────────────────────────────────────

  step(7, "Configuring Zitadel authentication");

  const authToken = await getAdminToken();
  console.log("");
  const { projectId, oidcClientId } = await runZitadelSetup(authToken);
  ok(`Project configured (id=${projectId})`);
  ok(`OIDC client id: ${oidcClientId}`);
  // The production container has no Docker, and the plain commands below use the development compose file.
  const inProductionContainer =
    process.env["NODE_ENV"] === "production" &&
    process.env["RUNNING_IN_DOCKER"] === "true";
  if (secretsFile) {
    const names = secretsFile.keyNames;
    if (names.length > 0) {
      warn(
        `New secrets written to the BOOTSTRAP_SECRETS_OUT file: ${names.join(", ")}. Load them into your secrets store, then delete the file. With OpenBao, kv patch the service paths that use them: kv put replaces the whole path.`,
      );
    } else {
      ok("No new secrets were created — nothing written");
    }
  } else {
    ok(".env.local updated with Zitadel credentials");
  }

  // Recreate api + frontend so both pick up the new env vars written above.
  // `docker restart` reuses the baked-in env; `docker compose up -d` re-reads
  // env_file and the environment: block, recreating the container if anything changed.
  if (!inProductionContainer) {
    info("Recreating api and frontend containers with updated credentials...");
    try {
      execSync("docker compose up -d --force-recreate ow-backend ow-frontend", {
        stdio: "ignore",
        cwd: ROOT,
      });
      ok("ow-backend and ow-frontend recreated with updated credentials");
    } catch {
      warn(
        "Could not recreate containers — run `docker compose up -d --force-recreate ow-backend ow-frontend` manually",
      );
    }
  }

  // The setup scripts do this themselves.
  if (EXTERNAL && !IN_DOCKER) {
    warn(
      `Set ZITADEL_URL=${ZITADEL_BROWSER_URL} in .env: a later docker compose up reads it there, not in .env.local`,
    );
  }

  // ── 8. Demo users ─────────────────────────────────────────────────────────────

  step(8, "Creating demo users");

  if (TARGET.demoUsers) {
    if (EXTERNAL) {
      warn(
        "Demo users share a password that is public. Anyone who can reach this Zitadel can sign in as them.",
      );
    }
    await createDemoUsers(authToken, projectId);
  } else {
    ok("Demo users are off — none created");
  }

  // ── 9. Module templates ───────────────────────────────────────────────────────

  step(9, "Module templates");

  ok(
    "Module templates are synced by the migration step (step 6) — no action needed",
  );
  info(
    "After changing packages/db/src/module-catalog.ts, re-run the migrations (pnpm db:migrate) to refresh the catalog.",
  );

  // ── 10. Summary ───────────────────────────────────────────────────────────────

  step(10, "Bootstrap complete");

  const appUrl =
    process.env["APP_URL"] ||
    process.env["CORS_ORIGIN"] ||
    `http://localhost:${process.env["ADMIN_UI_HOST_PORT"] ?? "3001"}`;

  const loginAccounts = TARGET.demoUsers
    ? `  ${BOLD}Login accounts${RESET}

  ${BOLD}OpenWind Admin${RESET}  (full platform access)
    Username:  ${YELLOW}owAdmin${RESET}
    Password:  ${YELLOW}${DEMO_PASSWORD}${RESET}

  ${BOLD}Portal User${RESET}  (end-user view)
    Username:  ${YELLOW}owUser${RESET}
    Password:  ${YELLOW}${DEMO_PASSWORD}${RESET}

  ${BOLD}Test Users${RESET}  (5 users with "user" role)
    testUser1 / testUser2 / testUser3 / testUser4 / testUser5
    Password:  ${YELLOW}${DEMO_PASSWORD}${RESET}

  ${BOLD}Vendor Approvers${RESET}  (agent + department role)
    itSecurity / legal / financeApprover
    Password:  ${YELLOW}${DEMO_PASSWORD}${RESET}`
    : `  ${BOLD}Login accounts${RESET}

    No demo users were created. In the Zitadel console, create a user (or pick one) and
    grant it the "admin" role on the OpenWind project, then sign in with it.`;
  const consoleLogin = EXTERNAL
    ? ""
    : `
    Username:  ${DIM}owZitadelAdmin@openwind.local${RESET}
    Password:  ${DIM}see ZITADEL_ADMIN_PASSWORD in .env.local${RESET}`;

  const lastStep = inProductionContainer
    ? `  ${YELLOW}${BOLD}  ⚠  One last step:${RESET} load any new secrets, then start OpenWind with the same compose files as this run.`
    : `  ${YELLOW}${BOLD}  ⚠  One last step:${RESET} recreate the app containers to apply credentials
  (setup.sh and setup.bat do this for you; a plain restart keeps the old values).
  In a new terminal, first set COMPOSE_PROJECT_NAME to the name setup printed:

    ${BOLD}docker compose up -d --force-recreate ow-backend ow-frontend${RESET}

  ${BOLD}─────────────────────────────────────────────────────────────${RESET}
  ${DIM}Rebuild after code changes:  docker compose up -d --build${RESET}
  ${DIM}Reset everything:            see "Resetting everything" in docs/local-setup.md${RESET}`;

  console.log(`
${BOLD}${GREEN}  ✅  OpenWind is ready!${RESET}

  ${BOLD}Open the app in your browser:${RESET}

    ${CYAN}${BOLD}${appUrl}${RESET}

  ${BOLD}─────────────────────────────────────────────────────────────${RESET}
${loginAccounts}

  ${BOLD}─────────────────────────────────────────────────────────────${RESET}
  ${BOLD}Zitadel console${RESET}  (identity provider — manage users, orgs, apps)

    URL:       ${CYAN}${ZITADEL_BROWSER_URL}${RESET}${consoleLogin}

  ${BOLD}─────────────────────────────────────────────────────────────${RESET}
${lastStep}
`);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
