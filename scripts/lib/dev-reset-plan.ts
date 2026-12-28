/**
 * Decides which two Docker Compose projects `pnpm dev:reset` may wipe. No Docker calls here, so every refusal is tested.
 *
 * Volume names are global to the Docker engine, so a wrong project name deletes another checkout's data. The rule is
 * to delete only what is provably this checkout's, and to throw otherwise.
 *
 * The proof is `../zitadel/docker-compose.yml`. The setup script writes it with a project name derived from the
 * checkout's path (`zitadel-<hash>`) and mounts that checkout's own `scripts/gen-pat.mjs`. The folder is shared by all
 * checkouts beside it and holds what the last setup wrote, so it can belong to another one.
 */
import { join } from "node:path";

export interface ComposeContainer {
  project: string;
  /** The `com.docker.compose.project.working_dir` label. */
  workingDir: string;
}

export interface ResetInput {
  checkoutDir: string;
  zitadelDir: string;
  /** The text of the compose file in `zitadelDir`, or null when there is none. */
  zitadelCompose: string | null;
  /** The project name Compose resolves in `checkoutDir`, from the shell, `.env` and the compose file. */
  composeName: string;
  /** Every Compose container on this engine, stopped ones too. */
  containers: ComposeContainer[];
}

export interface ResetPlan {
  openwind: string;
  zitadel: string;
}

/** `name:` in docker-compose.yml. Every checkout without a name of its own falls back to it. */
const SHARED_NAME = "openwind";

/** One spelling for a path that Windows, Git Bash (`/d/x`) and WSL (`/mnt/d/x`) write differently. */
function normalize(path: string): string {
  const slashed = path.replace(/\\/g, "/").replace(/\/+$/, "");
  const drive = /^(?:\/mnt)?\/([a-z])(\/.*)$|^([a-z]):(\/.*)$/i.exec(slashed);
  if (!drive) return slashed;
  return `${drive[1] ?? drive[3]}:${drive[2] ?? drive[4]}`.toLowerCase();
}

const samePath = (a: string, b: string): boolean =>
  normalize(a) === normalize(b);

function refuse(reason: string): never {
  throw new Error(
    `${reason}\nNothing was deleted. To reset by hand, see "Resetting everything" in docs/local-setup.md.`,
  );
}

export function planReset(input: ResetInput): ResetPlan {
  const { checkoutDir, zitadelDir, zitadelCompose, composeName } = input;
  const composeFile = join(zitadelDir, "docker-compose.yml");

  if (zitadelCompose === null) {
    refuse(
      `${composeFile} does not exist, so there is no way to tell which volumes belong to this checkout.`,
    );
  }
  const owner = /^\s*- (.+?)\/scripts\/gen-pat\.mjs:/m.exec(
    zitadelCompose.replace(/\\/g, "/"),
  )?.[1];
  if (!owner || !samePath(owner, checkoutDir)) {
    refuse(
      `${composeFile} was written by ${owner ? `the checkout in ${owner}` : "something else"}, not by this one.`,
    );
  }
  const zitadel = /^\uFEFF?name:\s*(\S+)\s*$/m.exec(zitadelCompose)?.[1] ?? "";
  const hash = /^zitadel-([a-z0-9]+)$/.exec(zitadel)?.[1];
  if (!hash) {
    refuse(
      `${composeFile} has the project name "${zitadel}", not the zitadel-<hash> that setup gives each checkout.`,
    );
  }

  // Only the name setup derives from this checkout's path. Any other one can be another checkout's, exported in this
  // shell by mistake: setup keeps an exported name, so even containers of this checkout under it prove nothing.
  const openwind = `openwind-${hash}`;
  if (composeName !== SHARED_NAME && composeName !== openwind) {
    refuse(
      `COMPOSE_PROJECT_NAME is "${composeName}", but setup's own name for this checkout is "${openwind}".`,
    );
  }

  const own = input.containers.filter((c) =>
    samePath(c.workingDir, checkoutDir),
  );
  const elsewhere = own.find((c) => c.project !== openwind);
  if (elsewhere) {
    refuse(
      `This checkout has containers in the project "${elsewhere.project}", but the reset would wipe "${openwind}".`,
    );
  }
  for (const [project, dir] of [
    [openwind, checkoutDir],
    [zitadel, zitadelDir],
  ] as const) {
    const foreign = input.containers.find(
      (c) => c.project === project && !samePath(c.workingDir, dir),
    );
    if (foreign) {
      refuse(
        `The project "${project}" also has containers started from ${foreign.workingDir || "an unknown folder"}.`,
      );
    }
  }
  return { openwind, zitadel };
}

/** Parses `docker ps` output with one `<project>\t<working dir>` line per container. */
export function parseContainers(output: string): ComposeContainer[] {
  return output
    .split(/\r?\n/)
    .filter((line) => line.trim() !== "")
    .map((line) => {
      const [project = "", workingDir = ""] = line.split("\t");
      return { project: project.trim(), workingDir: workingDir.trim() };
    });
}
