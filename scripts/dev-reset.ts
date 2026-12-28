#!/usr/bin/env tsx
/**
 * dev-reset.ts — confirmed, full local-dev reset (#202).
 *
 * `docker compose down` (keeps volumes) and `docker compose down -v` (wipes
 * them) are easy to confuse — picking the wrong one either leaves stale
 * containers around or silently deletes all local Postgres/MinIO/etc. data.
 * This wraps the destructive path behind an intent-revealing name and a
 * confirmation prompt, and always wipes BOTH the openwind and zitadel
 * volumes together: wiping only one side leaves a stale OIDC client secret
 * that no longer matches the other side's fresh bootstrap, breaking login
 * (see the "Resetting everything" section of docs/local-setup.md).
 *
 * Which projects those are is worked out in lib/dev-reset-plan.ts, which
 * refuses unless both provably belong to this checkout.
 *
 * TypeScript rather than bash (PR #318 review) so it runs natively on
 * Windows — this repo also ships setup.bat/setup.ps1 — without requiring a
 * bash shell on PATH.
 *
 * Run:
 *   pnpm dev:reset
 */

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import {
  parseContainers,
  planReset,
  type ResetPlan,
} from "./lib/dev-reset-plan.js";

const OW_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// Reviewer suggestion (PR #318): allow overriding the sibling zitadel
// checkout's location instead of always assuming ../zitadel.
const ZITA_DIR = resolve(
  process.env["ZITADEL_DIR"] ?? join(dirname(OW_DIR), "zitadel"),
);

/** The output of a read-only docker command; throws when it fails, so an unknown is never taken for "none". */
function dockerRead(args: string[]): string {
  const result = spawnSync("docker", args, { cwd: OW_DIR, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(
      `Could not run "docker ${args.join(" ")}": ${(result.stderr || String(result.error ?? "")).trim()}\nNothing was deleted.`,
    );
  }
  return result.stdout;
}

function plan(): ResetPlan {
  const composeFile = join(ZITA_DIR, "docker-compose.yml");
  const config = JSON.parse(
    dockerRead(["compose", "config", "--format", "json"]),
  ) as { name: string };
  return planReset({
    checkoutDir: OW_DIR,
    zitadelDir: ZITA_DIR,
    zitadelCompose: existsSync(composeFile)
      ? readFileSync(composeFile, "utf8")
      : null,
    composeName: config.name,
    containers: parseContainers(
      dockerRead([
        "ps",
        "--all",
        "--filter",
        "label=com.docker.compose.project",
        "--format",
        '{{.Label "com.docker.compose.project"}}\t{{.Label "com.docker.compose.project.working_dir"}}',
      ]),
    ),
  });
}

/** `-p` beats COMPOSE_PROJECT_NAME and the file's `name:`. COMPOSE_FILE names OpenWind's files, so not for Zitadel. */
function wipe(project: string, cwd: string, keepComposeFile: boolean): void {
  const env = { ...process.env };
  if (!keepComposeFile) delete env["COMPOSE_FILE"];
  const args = ["compose", "-p", project, "down", "-v"];
  const result = spawnSync("docker", args, { cwd, env, stdio: "inherit" });
  if (result.status !== 0) {
    console.error(
      `Command failed: docker ${args.join(" ")}\nThe reset is NOT complete: the OpenWind and Zitadel data may no longer match. Fix the error and run this again.`,
    );
    process.exit(result.status ?? 1);
  }
}

async function confirm(): Promise<boolean> {
  // Refuse rather than hang waiting for input that will never arrive (CI, a
  // git hook, or any non-interactive/piped invocation) — PR #318 review.
  if (!process.stdin.isTTY) {
    console.error(
      "dev:reset needs an interactive terminal to confirm this destructive " +
        "action — refusing to run non-interactively (CI, a hook, or piped stdin).",
    );
    return false;
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await new Promise<string>((resolve) => {
    rl.question("Type 'reset' to continue: ", resolve);
  });
  rl.close();
  return answer === "reset";
}

async function main(): Promise<void> {
  const { openwind, zitadel } = plan();

  console.log(
    "This will stop containers and DELETE all local Postgres/Redis/MinIO/OpenBao",
  );
  console.log(
    "data for this checkout (and its Zitadel instance), then remove .env.local.",
  );
  console.log(`  OpenWind project: ${openwind}  (${OW_DIR})`);
  console.log(`  Zitadel project:  ${zitadel}  (${ZITA_DIR})`);
  console.log(
    "Use 'pnpm dev:down' instead if you just want to stop containers and keep your data.",
  );
  console.log();

  if (!(await confirm())) {
    console.error("Aborted — nothing was deleted.");
    process.exit(1);
  }

  wipe(openwind, OW_DIR, true);
  wipe(zitadel, ZITA_DIR, false);

  rmSync(join(OW_DIR, ".env.local"), { force: true });

  console.log();
  console.log(
    "Reset complete. Run ./setup.sh (or setup.bat) again for a fresh environment.",
  );
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
