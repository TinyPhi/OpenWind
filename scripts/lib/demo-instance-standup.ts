/**
 * Pure helpers for scripts/demo-instance-standup.ts: the parts that decide things (is this issuer local, what goes in the
 * compose override, which Zitadel objects already exist), kept apart from the file, process and network work so they can
 * be tested with a fake Zitadel.
 */
import {
  ensureUserProjectRoles,
  type ZitadelCall,
} from "./zitadel-user-grants.js";

export type { ZitadelCall };

export const PROJECT_NAME = "OpenWind";
export const ROLE_KEY = "platform_admin";
export const PROVISIONING_USER = "ow-provisioning";
export const OVERRIDE_MARK = "# demo-instance-standup managed";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/**
 * This script switches on the platform-admin MFA bypass and creates a service account that can create organisations, so it
 * must only ever run against a Zitadel on this machine. Anything else is refused, not warned about.
 */
export function assertLocalIssuer(issuer: string, nodeEnv?: string): void {
  if (nodeEnv === "production") {
    throw new Error(
      "Refusing to run with NODE_ENV=production: this script is for a local demo instance only.",
    );
  }
  let host: string;
  try {
    host = new URL(issuer).hostname;
  } catch {
    throw new Error(`The Zitadel issuer "${issuer}" is not a URL.`);
  }
  if (!LOCAL_HOSTS.has(host)) {
    throw new Error(
      `Refusing to run against "${host}": the Zitadel issuer must be localhost, 127.0.0.1 or ::1. ` +
        "This script enables the platform-admin MFA bypass and creates a service account that can create organisations.",
    );
  }
}

/**
 * Hosts a Zitadel can have on a laptop stack: this machine, or another container on the same Docker network
 * (`zitadel`, the compose service name) or the host as the containers see it.
 */
const LOCAL_STACK_HOSTS = new Set([
  ...LOCAL_HOSTS,
  "zitadel",
  "host.docker.internal",
]);

/** The settings that say which Zitadel the stack really uses. APP_URL is left out: a phone on the LAN may reach the app. */
export const ZITADEL_SETTINGS = [
  "ZITADEL_URL",
  "ZITADEL_ISSUER",
  "ZITADEL_INTROSPECTION_URL",
  "VITE_ZITADEL_ISSUER",
] as const;

/** KEY=value lines of an env file, with surrounding quotes removed. Comments and blank lines are skipped. */
export function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (m?.[1] !== undefined && m[2] !== undefined) {
      out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
    }
  }
  return out;
}

/**
 * The guard that matters. `--issuer` only says where THIS script talks; the stack's own settings say which Zitadel the
 * backend trusts. A server can publish a Zitadel on localhost while `.env.local` points the backend at a real one, and
 * a check of the flag alone would pass there. So every Zitadel setting the stack uses, in the env file and in the
 * shell, must be on this machine or on its Docker network, and `--issuer` must be the same origin as ZITADEL_ISSUER.
 * With no env file there is nothing to verify, which is refused too.
 */
export function assertStackIsLocal(
  issuerFlag: string,
  envFiles: { dotEnv: string | null; dotEnvLocal: string | null },
  shellEnv: Record<string, string | undefined>,
): void {
  if (envFiles.dotEnvLocal === null) {
    throw new Error(
      "No .env.local: run ./setup.sh first. Without it there is no way to check which Zitadel the stack uses.",
    );
  }
  // Compose fills `${ZITADEL_URL}` in the backend's settings from the shell and from `.env`, not from `.env.local`, so
  // both files and the shell are read. assertComposeIsLocal then checks the result Compose actually produces.
  const sources: Array<[string, Record<string, string | undefined>]> = [
    [".env", parseEnvFile(envFiles.dotEnv ?? "")],
    [".env.local", parseEnvFile(envFiles.dotEnvLocal)],
    ["the shell", shellEnv],
  ];
  for (const name of ZITADEL_SETTINGS) {
    for (const [source, values] of sources) {
      assertUrlIsLocal(name, source, values[name]);
    }
  }
  // The issuer that takes effect is the shell's, then the files': compare that one with --issuer.
  const effective = [...sources]
    .reverse()
    .map(([, values]) => values.ZITADEL_ISSUER)
    .find((v) => v !== undefined && v !== "");
  assertSameOrigin(issuerFlag, effective);
}

function assertUrlIsLocal(
  name: string,
  source: string,
  value: string | undefined,
): void {
  if (value === undefined || value === "") return;
  let host: string;
  try {
    host = new URL(value).hostname;
  } catch {
    throw new Error(`${name} in ${source} is not a URL.`);
  }
  if (!LOCAL_STACK_HOSTS.has(host)) {
    throw new Error(
      `Refusing to run: ${name} in ${source} points at "${host}", which is not this machine or its Docker network. ` +
        "This stack uses a real Zitadel, and this script would enable the platform-admin MFA bypass on it.",
    );
  }
}

function assertSameOrigin(
  issuerFlag: string,
  effective: string | undefined,
): void {
  if (!effective) return;
  if (new URL(effective).origin !== new URL(issuerFlag).origin) {
    throw new Error(
      `--issuer (${new URL(issuerFlag).origin}) is not the stack's ZITADEL_ISSUER (${new URL(effective).origin}). Pass the same one.`,
    );
  }
}

type ComposeConfig = {
  services?: Record<string, { environment?: Record<string, unknown> }>;
};

const ZITADEL_NAME_PART = /ZITADEL|JWKS|INTROSPECT/;

function isZitadelEnvName(name: string): boolean {
  return ZITADEL_NAME_PART.test(name) || name.endsWith("_ISSUER");
}

/**
 * The authoritative check: what Docker Compose itself resolves for the services that talk to Zitadel, from the shell, `.env`,
 * `.env.local` and the compose file together (`docker compose config --format json`). Every URL-valued Zitadel setting
 * there must be local, `NODE_ENV` must not be production, and the issuer must be the same origin as `--issuer`. Fails closed:
 * a configuration without the backend in it is refused, not trusted.
 */
export function assertComposeIsLocal(
  config: unknown,
  issuerFlag: string,
): void {
  const services = (config as ComposeConfig | null)?.services;
  const backend = services?.["ow-backend"]?.environment;
  if (!services || !backend) {
    throw new Error(
      "Refusing to run: the effective compose configuration has no ow-backend, so there is no way to tell which Zitadel it uses.",
    );
  }
  for (const [service, def] of Object.entries(services)) {
    const env = def.environment ?? {};
    if (env.NODE_ENV === "production") {
      throw new Error(
        `Refusing to run: Compose sets NODE_ENV=production for ${service}. This script is for a local demo instance only.`,
      );
    }
    for (const [name, value] of Object.entries(env)) {
      if (!isZitadelEnvName(name) || typeof value !== "string") continue;
      if (/EXTERNAL_DOMAIN$/.test(name)) {
        const host = value.replace(/:\d+$/, "");
        if (host !== "" && !LOCAL_STACK_HOSTS.has(host)) {
          throw new Error(
            `Refusing to run: ${name} for ${service} is "${host}", which is not this machine or its Docker network.`,
          );
        }
      } else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
        assertUrlIsLocal(
          name,
          `the compose configuration of ${service}`,
          value,
        );
      }
    }
  }
  const issuer = backend.ZITADEL_ISSUER;
  assertSameOrigin(issuerFlag, typeof issuer === "string" ? issuer : undefined);
}

/** The Docker the script drives must be on this machine: a remote context would run the helper container elsewhere. */
export function assertLocalDocker(
  dockerHost: string | undefined,
  contextEndpoint: string,
): void {
  for (const [source, value] of [
    ["DOCKER_HOST", dockerHost],
    ["the current docker context", contextEndpoint],
  ] as const) {
    if (value === undefined || value === "") continue;
    if (/^(unix|npipe):\/\//.test(value)) continue;
    let host = "";
    try {
      host = new URL(value).hostname;
    } catch {
      // not a URL: refused below
    }
    if (!LOCAL_HOSTS.has(host)) {
      throw new Error(
        `Refusing to run: ${source} is "${value}", not a Docker on this machine.`,
      );
    }
  }
}

/** The shell's NODE_ENV is not the backend's: the backend reads it from .env.local, so that file is checked too. */
export function envFileSaysProduction(envFileText: string): boolean {
  return /^\s*NODE_ENV\s*=\s*["']?production["']?\s*$/m.test(envFileText);
}

/** The operator is a human account created here. Not the provisioning account, and no e-mail-shaped or odd names. */
export function assertOperatorName(name: string): void {
  if (name === PROVISIONING_USER) {
    throw new Error(
      `The operator cannot be ${PROVISIONING_USER}: that account's key sits in the worker's environment.`,
    );
  }
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{2,63}$/.test(name)) {
    throw new Error(
      `"${name}" is not a valid operator user name (3 to 64 letters, digits, dot, dash or underscore).`,
    );
  }
}

export interface ProvisioningKey {
  type: string;
  keyId: string;
  key: string;
  userId: string;
  expirationDate?: string;
}

/** The settings the stand-up owns in .env.local. Both the containers (env_file) and the host `demo:*` commands read that file. */
export const ENV_KEY_NAME = "ZITADEL_PROVISIONING_KEY_JSON";
export const ENV_BYPASS_NAME = "PLATFORM_ADMIN_MFA_DEV_BYPASS";
/** The raw-JSON form of the same key. The config prefers it over the base64 form, so a stale one would shadow a new key. */
export const ENV_LEGACY_KEY_NAME = "ZITADEL_PROVISIONING_SERVICE_ACCOUNT_KEY";

/** The key as the config's base64 form reads it (ZITADEL_PROVISIONING_KEY_JSON), which needs no quoting in an env file. */
export function encodeProvisioningKey(key: ProvisioningKey): string {
  return Buffer.from(JSON.stringify(key), "utf8").toString("base64");
}

/**
 * Sets some KEY=value lines in an env file and removes others, leaving every other line (comments, blank lines, other
 * settings) exactly as it was. A key that is already there is replaced in place, and a repeated one is dropped, because
 * the last value wins in some readers and the first in others. A missing key is appended. Values may not span lines.
 */
export function upsertEnvLines(
  text: string,
  set: Record<string, string>,
  remove: readonly string[] = [],
): string {
  for (const [name, value] of Object.entries(set)) {
    if (/[\r\n]/.test(value)) {
      throw new Error(`The value for ${name} spans more than one line.`);
    }
  }
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  if (lines[lines.length - 1] === "") lines.pop();
  const written = new Set<string>();
  const out: string[] = [];
  for (const line of lines) {
    const name = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(
      line,
    )?.[1];
    if (name !== undefined && remove.includes(name)) continue;
    if (name !== undefined && Object.hasOwn(set, name)) {
      if (written.has(name)) continue;
      written.add(name);
      out.push(`${name}=${set[name]}`);
      continue;
    }
    out.push(line);
  }
  for (const [name, value] of Object.entries(set)) {
    if (!written.has(name)) out.push(`${name}=${value}`);
  }
  return out.join(eol) + eol;
}

function asProvisioningKey(value: unknown): ProvisioningKey | null {
  const parsed = value as Partial<ProvisioningKey> | null;
  if (
    parsed !== null &&
    typeof parsed === "object" &&
    typeof parsed.userId === "string" &&
    typeof parsed.key === "string" &&
    typeof parsed.keyId === "string"
  ) {
    return parsed as ProvisioningKey; // the three fields the script reads were checked just above
  }
  return null;
}

/** The provisioning key already in .env.local (base64 form, else the raw-JSON form), or null when absent or unreadable. */
export function parseEnvKey(text: string): ProvisioningKey | null {
  const env = parseEnvFile(text);
  const candidates: (() => unknown)[] = [
    () =>
      JSON.parse(
        Buffer.from(env[ENV_KEY_NAME] ?? "", "base64").toString("utf8"),
      ),
    () => JSON.parse(env[ENV_LEGACY_KEY_NAME] ?? ""),
  ];
  for (const read of candidates) {
    try {
      const key = asProvisioningKey(read());
      if (key) return key;
    } catch {
      // an unreadable key is treated as absent and replaced
    }
  }
  return null;
}

/**
 * True for a compose override that an earlier version of this script wrote: it began with the marker. A file that only
 * mentions the marker further down (a hand-written one that quotes it) is not ours to delete.
 */
export function isManagedOverride(text: string): boolean {
  return text.startsWith(`${OVERRIDE_MARK}\n`);
}

/** The key in an override file an earlier version of this script wrote, or null when there is none or it does not parse. */
export function parseOverrideKey(text: string): ProvisioningKey | null {
  const m = /ZITADEL_PROVISIONING_SERVICE_ACCOUNT_KEY: '(.*)'\n/.exec(text);
  if (!m?.[1]) return null;
  try {
    return asProvisioningKey(JSON.parse(m[1]));
  } catch {
    return null; // an unreadable key is treated as absent and replaced
  }
}

/** A ZitadelCall over fetch. A non-2xx answer throws an Error that names the status and path, which ensureUserProjectRoles reads. */
export function makeFetchCall(
  base: string,
  fetchImpl: typeof fetch = fetch,
): ZitadelCall {
  return async (path, token, options = {}) => {
    const res = await fetchImpl(base.replace(/\/$/, "") + path, {
      method: options.method ?? "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      ...(options.body === undefined
        ? {}
        : { body: JSON.stringify(options.body) }),
      // A redirect would carry a request body (the operator's password) to wherever it points.
      redirect: "error",
    });
    const text = await res.text();
    if (!res.ok)
      throw new Error(`HTTP ${res.status} ${path}: ${text.slice(0, 300)}`);
    return text ? (JSON.parse(text) as unknown) : {};
  };
}

/** An HTTP 409, or Zitadel's own "already exists" code (6) in the body. Free text that merely says so does not count. */
function isConflict(error: unknown): boolean {
  const message = String(error).toLowerCase();
  return message.includes("http 409") || /"code"\s*:\s*6\b/.test(message);
}

export async function findProjectId(
  call: ZitadelCall,
  token: string,
): Promise<string> {
  const res = (await call("/management/v1/projects/_search", token, {
    method: "POST",
    body: { queries: [] },
  })) as {
    result?: Array<{ id: string; name: string }>;
  };
  const project = res.result?.find((p) => p.name === PROJECT_NAME);
  if (!project)
    throw new Error(
      `No Zitadel project named "${PROJECT_NAME}": has setup.sh finished?`,
    );
  return project.id;
}

/** Creates the platform_admin role; true when it was created, false when it already existed. */
export async function ensureRole(
  call: ZitadelCall,
  token: string,
  projectId: string,
): Promise<boolean> {
  try {
    await call(`/management/v1/projects/${projectId}/roles`, token, {
      method: "POST",
      body: {
        roleKey: ROLE_KEY,
        displayName: "Platform admin",
        group: "platform",
      },
    });
    return true;
  } catch (error) {
    if (isConflict(error)) return false;
    throw error;
  }
}

async function findUserId(
  call: ZitadelCall,
  token: string,
  userName: string,
): Promise<string | null> {
  const res = (await call("/management/v1/users/_search", token, {
    method: "POST",
    body: {
      queries: [
        { userNameQuery: { userName, method: "TEXT_QUERY_METHOD_EQUALS" } },
      ],
    },
  })) as { result?: Array<{ id: string }> };
  return res.result?.[0]?.id ?? null;
}

export interface OperatorResult {
  userId: string;
  /** Set only when the user was created now; an existing user's password is never read or changed. */
  password: string | null;
}

export async function ensureOperator(
  call: ZitadelCall,
  token: string,
  userName: string,
  projectId: string,
  makePassword: () => string,
): Promise<OperatorResult> {
  let userId = await findUserId(call, token, userName);
  let password: string | null = null;
  if (userId === null) {
    password = makePassword();
    const created = (await call("/management/v1/users/human/_import", token, {
      method: "POST",
      body: {
        userName,
        profile: {
          firstName: "Demo",
          lastName: "Operator",
          displayName: "Demo Operator",
        },
        email: { email: `${userName}@openwind.local`, isEmailVerified: true },
        password,
        passwordChangeRequired: false,
      },
    })) as { userId?: string };
    if (!created.userId)
      throw new Error("Zitadel did not return a user id for the operator.");
    userId = created.userId;
  }
  await ensureUserProjectRoles(call, token, userId, projectId, [ROLE_KEY]);
  return { userId, password };
}

export interface ProvisioningResult {
  key: ProvisioningKey;
  /** True when a new key was minted; false when the one already in the override file was kept. */
  keyCreated: boolean;
  /**
   * Other keys the account has that are still valid (a key replaced earlier, a console-made one). They are not removed:
   * the script cannot know whether another instance uses one. The caller says so, so the operator can.
   */
  otherKeyIds: string[];
}

export async function ensureProvisioningAccount(
  call: ZitadelCall,
  token: string,
  existingKey: ProvisioningKey | null,
): Promise<ProvisioningResult> {
  let userId = await findUserId(call, token, PROVISIONING_USER);
  let reuse = existingKey;
  if (userId === null) {
    const created = (await call("/management/v1/users/machine", token, {
      method: "POST",
      body: {
        userName: PROVISIONING_USER,
        name: "OpenWind sandbox provisioning",
        description:
          "Creates and deletes sandbox orgs and users (IAM_ORG_MANAGER)",
        accessTokenType: "ACCESS_TOKEN_TYPE_JWT",
      },
    })) as { userId?: string };
    if (!created.userId)
      throw new Error(
        "Zitadel did not return a user id for the provisioning account.",
      );
    userId = created.userId;
    reuse = null;
  }
  try {
    await call("/admin/v1/members", token, {
      method: "POST",
      body: { userId, roles: ["IAM_ORG_MANAGER"] },
    });
  } catch (error) {
    if (!isConflict(error)) throw error;
    // The account is already an instance member. A conflict says nothing about its roles, so read them: the key about
    // to be written must not be wider than IAM_ORG_MANAGER.
    const members = (await call("/admin/v1/members/_search", token, {
      method: "POST",
      body: { queries: [{ userIdQuery: { userId } }] },
    })) as { result?: Array<{ userId?: string; roles?: string[] }> };
    const roles = members.result?.find((m) => m.userId === userId)?.roles ?? [];
    const wider = roles.filter((r) => r !== "IAM_ORG_MANAGER");
    if (wider.length > 0 || roles.length === 0) {
      throw new Error(
        `${PROVISIONING_USER} is already an instance member with ${roles.length === 0 ? "no readable role" : `the role(s) ${wider.join(", ")}`}. ` +
          "Its key must be IAM_ORG_MANAGER only: remove the account's instance membership in the Zitadel console and run this again.",
      );
    }
  }
  // A key on file is kept only while Zitadel still has it: one removed in the console, or expired, would otherwise be
  // reported as "kept" and the first sandbox would fail with the error this script exists to remove.
  const existingKeyIds = await listKeyIds(call, token, userId);
  if (
    reuse &&
    reuse.userId === userId &&
    existingKeyIds.includes(reuse.keyId)
  ) {
    return {
      key: reuse,
      keyCreated: false,
      otherKeyIds: existingKeyIds.filter((id) => id !== reuse.keyId),
    };
  }

  const minted = (await call(`/management/v1/users/${userId}/keys`, token, {
    method: "POST",
    body: { type: "KEY_TYPE_JSON", expirationDate: "2030-01-01T00:00:00Z" },
  })) as { keyDetails?: string };
  if (!minted.keyDetails)
    throw new Error("Zitadel did not return key details.");
  const key = JSON.parse(
    Buffer.from(minted.keyDetails, "base64").toString("utf8"),
  ) as ProvisioningKey;
  return { key, keyCreated: true, otherKeyIds: existingKeyIds };
}

async function listKeyIds(
  call: ZitadelCall,
  token: string,
  userId: string,
): Promise<string[]> {
  const res = (await call(
    `/management/v1/users/${userId}/keys/_search`,
    token,
    {
      method: "POST",
      body: {},
    },
  )) as { result?: Array<{ id?: string; expirationDate?: string }> };
  const now = Date.now();
  // A key whose expiry has passed is no use to the worker, so it must not count as "still there".
  return (res.result ?? []).flatMap((k) =>
    k.id && !(k.expirationDate && Date.parse(k.expirationDate) <= now)
      ? [k.id]
      : [],
  );
}
