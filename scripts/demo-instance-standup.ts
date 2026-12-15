/**
 * Does the things ./setup.sh leaves out, so a platform admin can create sandboxes from the dashboard on a laptop:
 *
 *   1. The `platform_admin` project role in the OpenWind Zitadel project, and an operator user who holds it.
 *   2. A narrow provisioning service account (`ow-provisioning`, instance-level IAM_ORG_MANAGER) and its JSON key.
 *
 * It then writes a gitignored docker-compose.override.yml in this checkout that gives ow-worker the key and sets
 * PLATFORM_ADMIN_MFA_DEV_BYPASS=true on ow-backend (the config refuses that flag in production), so the platform-admin
 * login needs no e-mailed code and the notifications stack is not needed.
 *
 * Local only. Before it touches Docker, the network or a file it refuses unless every Zitadel setting the stack uses (in
 * .env.local and in the shell) is on this machine or its Docker network, and when NODE_ENV is production there, in the
 * shell, or in a production COMPOSE_FILE, or when Docker is not on this machine. Safe to run again: it reuses what exists.
 * The key is never printed; the operator's password is printed once, as soon as the operator is created.
 *
 *   pnpm demo:instance-standup [--zitadel ../zitadel] [--issuer http://localhost:8080] [--operator demo.operator] [--force]
 *
 * The management token comes from the same ow-zita-setup helper container that setup.sh uses. Like setup.sh's own, that
 * token stays valid in Zitadel (until 2030); only its file on disk is deleted, straight after use. Run it from the OpenWind
 * checkout that runs the stack. See docs/local-setup.md, "A demo instance on a laptop".
 */
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  copyFileSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  assertComposeIsLocal,
  assertLocalDocker,
  assertLocalIssuer,
  assertOperatorName,
  assertStackIsLocal,
  ensureOperator,
  ensureProvisioningAccount,
  ensureRole,
  envFileSaysProduction,
  findProjectId,
  isManagedOverride,
  makeFetchCall,
  parseOverrideKey,
  renderOverride,
  type ZitadelCall,
} from "./lib/demo-instance-standup.js";

interface Args {
  zitadel: string;
  issuer: string;
  operator: string;
  force: boolean;
}

function parseArgs(argv: string[]): Args {
  const get = (name: string): string | undefined => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  return {
    zitadel: resolve(get("--zitadel") ?? "../zitadel"),
    issuer: get("--issuer") ?? "http://localhost:8080",
    operator: get("--operator") ?? "demo.operator",
    force: argv.includes("--force"),
  };
}

/** What run() needs from outside the process, so a test can prove the guards fire before any of it is touched. */
export interface Deps {
  mintToken: (zitadelDir: string) => string;
  makeCall: (issuer: string) => ZitadelCall;
  /** The endpoint of the current docker context, or "" when it cannot be read. */
  dockerEndpoint: () => string;
  /**
   * What Docker Compose resolves for this checkout (`docker compose config --format json`): the shell, `.env`, `.env.local`
   * and the compose file together. Throws when it cannot be read; the caller then refuses rather than trusts.
   */
  composeConfig: (cwd: string) => unknown;
  out: (line: string) => void;
  err: (line: string) => void;
}

/**
 * Reads a file as text, or null when it does not exist. One open, no separate existence check, so nothing can change
 * between the check and the read. `noFollow` refuses a symbolic link instead of following it.
 */
function readTextIfPresent(path: string, noFollow = false): string | null {
  let fd: number;
  try {
    fd = openSync(
      path,
      constants.O_RDONLY | (noFollow ? constants.O_NOFOLLOW : 0),
    );
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return null;
    if (code === "ELOOP") {
      throw new Error(
        `${path} is a symbolic link: replace it with a plain file first.`,
      );
    }
    throw error;
  }
  try {
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}

/** Mints a management token with the helper container setup.sh uses, reads it, and deletes the file. */
function mintToken(zitadelDir: string): string {
  const compose = resolve(zitadelDir, "docker-compose.yml");
  const composeText = readTextIfPresent(compose);
  if (composeText === null) {
    throw new Error(
      `${compose} not found: run ./setup.sh first, it creates the Zitadel project.`,
    );
  }
  const name = /^name:\s*(\S+)/m.exec(composeText)?.[1];
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.COMPOSE_FILE;
  if (name) env.COMPOSE_PROJECT_NAME = name;
  const patFile = resolve(zitadelDir, "output", "pat.txt");
  rmSync(patFile, { force: true });
  const run = spawnSync(
    "docker",
    ["compose", "--profile", "setup", "run", "--rm", "ow-zita-setup"],
    { cwd: zitadelDir, env, encoding: "utf8" },
  );
  try {
    const pat = run.status === 0 ? readTextIfPresent(patFile) : null;
    if (pat === null) {
      throw new Error(
        `Could not mint a management token (is Zitadel running?):\n${(run.stdout + run.stderr).slice(-600)}`,
      );
    }
    return pat.trim();
  } finally {
    try {
      rmSync(patFile, { force: true });
    } catch (error) {
      // Do not hide the real error, but do not leave the token file quietly either.
      process.stderr.write(
        `  !  could not delete ${patFile}: ${String(error)}. Delete it by hand.\n`,
      );
    }
  }
}

function currentDockerEndpoint(): string {
  const r = spawnSync(
    "docker",
    ["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"],
    { encoding: "utf8" },
  );
  return r.status === 0 ? r.stdout.trim() : "";
}

/** The output holds every resolved setting, secrets included: it is parsed in memory and never printed. */
function currentComposeConfig(cwd: string): unknown {
  const r = spawnSync("docker", ["compose", "config", "--format", "json"], {
    cwd,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  if (r.status !== 0) {
    throw new Error(
      `Could not read the effective compose configuration, so there is no way to tell which Zitadel the stack uses:\n${r.stderr.slice(-300)}`,
    );
  }
  try {
    return JSON.parse(r.stdout) as unknown;
  } catch {
    throw new Error(
      "Could not read the effective compose configuration (its output was not JSON). It needs a Docker Compose that supports `docker compose config --format json` (tested with v5.5.0).",
    );
  }
}

const defaultDeps: Deps = {
  mintToken,
  makeCall: (issuer) => makeFetchCall(issuer),
  dockerEndpoint: currentDockerEndpoint,
  composeConfig: currentComposeConfig,
  out: (line) => process.stdout.write(`${line}\n`),
  err: (line) => process.stderr.write(`${line}\n`),
};

/** Writes the override through a 0600 temp file and a rename, so the key is never briefly readable by others. */
function writeOverride(path: string, text: string): void {
  const tmp = `${path}.tmp`;
  rmSync(tmp, { force: true });
  writeFileSync(tmp, text, { mode: 0o600, flag: "wx" });
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
}

/** Returns the exit code; the caller passes it to process.exit, so a failure is never hidden by a later exit(0). */
export async function run(
  argv: string[],
  cwd = process.cwd(),
  deps: Deps = defaultDeps,
): Promise<number> {
  const args = parseArgs(argv);
  try {
    // Every guard first: nothing below this block touches Docker, the network or a file until all of them pass.
    assertLocalIssuer(args.issuer, process.env.NODE_ENV);
    assertOperatorName(args.operator);
    if (readTextIfPresent(resolve(cwd, "docker-compose.yml")) === null) {
      throw new Error(
        `${cwd} has no docker-compose.yml: run this from the OpenWind checkout that runs the stack.`,
      );
    }
    const envLocal = readTextIfPresent(resolve(cwd, ".env.local"));
    const dotEnv = readTextIfPresent(resolve(cwd, ".env"));
    assertStackIsLocal(
      args.issuer,
      { dotEnv, dotEnvLocal: envLocal },
      process.env,
    );
    for (const [name, text] of [
      [".env", dotEnv],
      [".env.local", envLocal],
    ] as const) {
      if (text !== null && envFileSaysProduction(text)) {
        throw new Error(
          `${name} sets NODE_ENV=production: this script is for a local demo instance only.`,
        );
      }
    }
    if (/prod/i.test(process.env.COMPOSE_FILE ?? "")) {
      throw new Error(
        "COMPOSE_FILE names a production compose file: this script is for a local demo instance only.",
      );
    }
    assertLocalDocker(process.env.DOCKER_HOST, deps.dockerEndpoint());
    // The authoritative check, last of the guards because it runs Docker: what Compose really resolves.
    assertComposeIsLocal(deps.composeConfig(cwd), args.issuer);

    const overridePath = resolve(cwd, "docker-compose.override.yml");
    const existing = readTextIfPresent(overridePath, true);
    if (existing !== null && !isManagedOverride(existing) && !args.force) {
      throw new Error(
        `${overridePath} exists and was not written by this script. Merge it by hand, or pass --force to replace it (a .bak copy is kept).`,
      );
    }

    const token = deps.mintToken(args.zitadel);
    const call = deps.makeCall(args.issuer);

    const projectId = await findProjectId(call, token);
    deps.out(`  ok project OpenWind ${projectId}`);
    deps.out(
      `  ok role platform_admin ${(await ensureRole(call, token, projectId)) ? "created" : "exists"}`,
    );

    const operator = await ensureOperator(
      call,
      token,
      args.operator,
      projectId,
      () => `${randomBytes(12).toString("base64url")}Aa1#`,
    );
    deps.out(
      `  ok operator ${args.operator} ${operator.password ? "created" : "exists (password unchanged)"}, holds platform_admin`,
    );
    // Printed now, not at the end: if a later step fails, a re-run will say "exists" and never show it again.
    if (operator.password) {
      deps.out(`  operator password (shown once): ${operator.password}`);
    }

    const provisioning = await ensureProvisioningAccount(
      call,
      token,
      existing === null ? null : parseOverrideKey(existing),
    );
    deps.out(
      `  ok ow-provisioning holds IAM_ORG_MANAGER only; key ${provisioning.keyCreated ? "created" : "kept (Zitadel still has it)"}`,
    );

    if (existing !== null && !isManagedOverride(existing)) {
      copyFileSync(overridePath, `${overridePath}.bak`);
      chmodSync(`${overridePath}.bak`, 0o600);
      deps.out(`  ok kept a copy of the old file as ${overridePath}.bak`);
    }
    writeOverride(overridePath, renderOverride(provisioning.key));
    deps.out(`  ok wrote ${overridePath} (mode 600, gitignored)`);
    if (provisioning.otherKeyIds.length > 0) {
      deps.out(
        `  !  ow-provisioning has ${provisioning.otherKeyIds.length} other valid key(s) (${provisioning.otherKeyIds.join(", ")}). ` +
          "Delete the ones you do not use in the Zitadel console; they stay valid until 2030.",
      );
    }

    deps.out("");
    deps.out("Next:");
    deps.out(
      "  export COMPOSE_PROJECT_NAME=<the project name setup.sh printed>",
    );
    deps.out(
      "  docker compose up -d ow-backend ow-worker      # by name: .env.local may set COMPOSE_PROFILES=reporting",
    );
    deps.out(`  sign in at <app>/platform-admin/login as ${args.operator}`);
    return 0;
  } catch (error) {
    deps.err(
      `\n  x  ${error instanceof Error ? error.message : String(error)}\n`,
    );
    return 1;
  }
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  run(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error: unknown) => {
      process.stderr.write(`${String(error)}\n`);
      process.exit(1);
    },
  );
}
