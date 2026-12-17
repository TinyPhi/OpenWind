/**
 * Does the things ./setup.sh leaves out, so a platform admin can create sandboxes from the dashboard on a laptop:
 *
 *   1. The `platform_admin` project role in the OpenWind Zitadel project, and an operator user who holds it.
 *   2. A narrow provisioning service account (`ow-provisioning`, instance-level IAM_ORG_MANAGER) and its JSON key.
 *
 * It then writes the key (ZITADEL_PROVISIONING_KEY_JSON, base64) and PLATFORM_ADMIN_MFA_DEV_BYPASS=true into the
 * gitignored .env.local, which the containers (env_file) and the host `demo:*` commands both read. The config refuses the
 * bypass in production, and with it the platform-admin login needs no e-mailed code, so the notifications stack is not
 * needed. Only those two lines change; every other line of .env.local is kept, and the file is replaced atomically,
 * keeping its mode. An override file an earlier version of this script wrote is read for its key and then removed.
 *
 * Local only. Before it touches Docker, the network or a file it refuses unless every Zitadel setting the stack uses (in
 * .env.local and in the shell) is on this machine or its Docker network, and when NODE_ENV is production there, in the
 * shell, or in a production COMPOSE_FILE, or when Docker is not on this machine. Safe to run again: it reuses what exists.
 * The key is never printed; the operator's password is printed once, as soon as the operator is created.
 *
 *   pnpm demo:instance-standup [--zitadel ../zitadel] [--issuer http://localhost:8080] [--operator demo.operator]
 *
 * The management token comes from the same ow-zita-setup helper container that setup.sh uses. Like setup.sh's own, that
 * token expires in Zitadel four hours after it is made; its file on disk is deleted straight after use. Run it from the OpenWind
 * checkout that runs the stack. See docs/local-setup.md, "A demo instance on a laptop".
 */
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  fstatSync,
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
  encodeProvisioningKey,
  ENV_BYPASS_NAME,
  ENV_KEY_NAME,
  ENV_LEGACY_KEY_NAME,
  ensureOperator,
  ensureProvisioningAccount,
  ensureRole,
  envFileSaysProduction,
  findProjectId,
  isManagedOverride,
  makeFetchCall,
  parseEnvKey,
  parseOverrideKey,
  upsertEnvLines,
  type ZitadelCall,
} from "./lib/demo-instance-standup.js";

interface Args {
  zitadel: string;
  issuer: string;
  operator: string;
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
  return readFileIfPresent(path, noFollow)?.text ?? null;
}

/** The same single-open read, and the file's permission bits from the same handle. */
function readFileIfPresent(
  path: string,
  noFollow = false,
): { text: string; mode: number } | null {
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
    return { mode: fstatSync(fd).mode & 0o777, text: readFileSync(fd, "utf8") };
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

/**
 * Replaces a file that holds a secret through a temporary file and a rename. The text goes into a 0600 file first, so it
 * is never briefly readable by others, and the file then takes `mode` (the replaced file's own mode, so a bind mount that
 * a container user reads keeps working) before the rename.
 */
function writeSecretFile(path: string, text: string, mode = 0o600): void {
  const tmp = `${path}.tmp`;
  rmSync(tmp, { force: true });
  writeFileSync(tmp, text, { mode: 0o600, flag: "wx" });
  chmodSync(tmp, mode);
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
    // Not followed if it is a symbolic link: it is replaced by a rename below, which would swap the link for a plain file.
    const envLocalFile = readFileIfPresent(resolve(cwd, ".env.local"), true);
    const envLocal = envLocalFile?.text ?? null;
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

    // An override from an earlier version of this script is read for its key, so a key Zitadel still has is kept, and is
    // removed once .env.local holds the same settings. One this script did not write is left alone.
    const overridePath = resolve(cwd, "docker-compose.override.yml");
    const oldOverride = readTextIfPresent(overridePath, true);
    const managedOverride =
      oldOverride !== null && isManagedOverride(oldOverride)
        ? oldOverride
        : null;
    const keyOnFile =
      (envLocal === null ? null : parseEnvKey(envLocal)) ??
      (managedOverride === null ? null : parseOverrideKey(managedOverride));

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
      keyOnFile,
    );
    deps.out(
      `  ok ow-provisioning holds IAM_ORG_MANAGER only; key ${provisioning.keyCreated ? "created" : "kept (Zitadel still has it)"}`,
    );

    // envLocalFile is not null here: assertStackIsLocal refuses a missing .env.local before anything else runs.
    // The guards judged the text read at the start. Zitadel calls have happened since, so the write must be built from
    // that same text: if the file changed meanwhile, writing would overwrite the change on the strength of a stale check.
    const envLocalPath = resolve(cwd, ".env.local");
    const latest = readFileIfPresent(envLocalPath, true);
    if (envLocalFile === null || latest?.text !== envLocalFile.text) {
      throw new Error(
        `${envLocalPath} changed while this script was running, so nothing was written. Run it again.`,
      );
    }
    writeSecretFile(
      envLocalPath,
      upsertEnvLines(
        envLocalFile.text,
        {
          [ENV_KEY_NAME]: encodeProvisioningKey(provisioning.key),
          [ENV_BYPASS_NAME]: "true",
        },
        [ENV_LEGACY_KEY_NAME],
      ),
      envLocalFile.mode,
    );
    deps.out(
      `  ok wrote ${ENV_KEY_NAME} and ${ENV_BYPASS_NAME} to ${envLocalPath} (mode ${envLocalFile.mode.toString(8)} kept, gitignored; no other line changed)`,
    );
    if (managedOverride !== null) {
      rmSync(overridePath);
      deps.out(
        `  ok removed the old ${overridePath} that an earlier run wrote; .env.local holds those settings now`,
      );
    } else if (oldOverride !== null) {
      // A compose override's `environment` beats `env_file`, so one that sets either name would defeat what was just written.
      const shadows = [ENV_BYPASS_NAME, ENV_KEY_NAME, ENV_LEGACY_KEY_NAME]
        .filter((name) => oldOverride.includes(name))
        .join(", ");
      deps.out(
        shadows === ""
          ? `  !  ${overridePath} exists and was not written by this script; it is left as it is.`
          : `  !  ${overridePath} was not written by this script and sets ${shadows}. Compose gives it priority over .env.local, so the platform-admin login or sandbox creation will not work until you remove those lines from it.`,
      );
    }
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
      "  docker compose up -d --force-recreate ow-backend ow-worker   # by name: .env.local may set COMPOSE_PROFILES=reporting",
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
