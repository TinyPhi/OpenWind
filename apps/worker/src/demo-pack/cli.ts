/**
 * Demo-pack CLI (docs/specs/demo-packs.md T1, T26).
 *
 *   pnpm demo:validate <pack-id>
 *   pnpm demo:apply <pack-id> --tenant <uuid> [--persona <id>=<userId> ...] [--wipe] [--grant-roles]
 *
 * apply only ever targets a sandbox tenant. --wipe runs the sandbox reset job first, so the
 * wipe set, lock, queued-job cancellation and audit are exactly what the platform admin's Reset
 * does; it is refused for a sandbox that has core modules installed, because reset would then
 * reseed their sample data into the pack's tenant.
 */
import { eq } from "drizzle-orm";
import { ensureSandboxUserRoles } from "@platform/auth";
import { env } from "@platform/config";
import { db, tenants } from "@platform/db";
import {
  applyPack,
  assertApplicableTenant,
  type ApplyResult,
} from "./apply.js";
import { verifyPack } from "./verify.js";
import { PackApplyError } from "./apply-config.js";
import {
  formatIssues,
  loadPack,
  PackLoadError,
  resolvePackDir,
} from "./loader.js";

// The CLI's normal output goes to stdout; the lint rule reserves console for warn and error.
function out(line: string): void {
  process.stdout.write(`${line}\n`);
}

interface Args {
  command: "validate" | "apply" | "verify";
  packId: string;
  tenantId?: string | undefined;
  personas: Record<string, string>;
  wipe: boolean;
  grantRoles: boolean;
}

function usage(): never {
  console.error(
    [
      "usage:",
      "  demo:validate <pack-id>",
      "  demo:apply <pack-id> --tenant <uuid> [--persona <id>=<userId> ...] [--wipe] [--grant-roles]",
      "  demo:verify <pack-id> --tenant <uuid>",
    ].join("\n"),
  );
  process.exit(2);
}

function parseArgs(argv: string[]): Args {
  const [command, packId, ...rest] = argv;
  if (
    (command !== "validate" && command !== "apply" && command !== "verify") ||
    !packId
  )
    usage();
  const args: Args = {
    command,
    packId,
    personas: {},
    wipe: false,
    grantRoles: false,
  };
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i];
    if (flag === "--tenant") args.tenantId = rest[++i];
    else if (flag === "--persona") {
      const pair = rest[++i] ?? "";
      const eq = pair.indexOf("=");
      if (eq <= 0) usage();
      args.personas[pair.slice(0, eq)] = pair.slice(eq + 1);
    } else if (flag === "--wipe") args.wipe = true;
    else if (flag === "--grant-roles") args.grantRoles = true;
    else usage();
  }
  if (command !== "validate" && !args.tenantId) usage();
  return args;
}

async function wipeTenant(tenantId: string): Promise<void> {
  // A platform operator command: it reads tenants.config with the platform connection and no tenant
  // context, like the sandbox reset job it then runs. The tenant is addressed by id on purpose, and
  // assertApplicableTenant has already refused anything that is not a sandbox.
  const [tenant] = await db
    .select({ config: tenants.config })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .limit(1);
  const config = (tenant?.config ?? {}) as Record<string, unknown>;
  const installed = Array.isArray(config["installed_modules"])
    ? config["installed_modules"]
    : [];
  if (installed.length > 0) {
    throw new PackApplyError([
      `--wipe refused: this sandbox has core modules installed (${installed.join(", ")}) and reset would reseed their sample data. Create the sandbox with no modules selected.`,
    ]);
  }
  // Imported on demand: the module starts a BullMQ worker when loaded, which only a wipe needs.
  const reset = await import("../sandbox-reset-worker.js");
  try {
    await reset.processSandboxResetJob({
      data: { tenantId, requestedBy: "demo-pack-cli" },
    });
  } finally {
    await reset.stopSandboxResetWorker();
  }
}

async function grantRoles(
  tenantId: string,
  result: ApplyResult,
): Promise<void> {
  const [tenant] = await db
    .select({ orgId: tenants.zitadelOrgId })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .limit(1);
  if (!tenant?.orgId) {
    console.warn("  --grant-roles: tenant has no Zitadel org, skipping");
    return;
  }
  for (const p of result.personas) {
    if (p.role === "user") continue; // sandbox accounts already carry the user role
    const ok = await ensureSandboxUserRoles(p.userId, tenant.orgId, [p.role]);
    out(
      ok
        ? `  granted ${p.role} to ${p.email ?? p.userId}`
        : `  did not grant ${p.role} to ${p.email ?? p.userId}: see the log for the reason. If it says the tenant is not a sandbox or the user belongs to another organisation, do not grant it by hand; otherwise set the role in the Zitadel console`,
    );
  }
}

function printResult(result: ApplyResult): void {
  out(
    `\nApplied ${result.packId} v${result.packVersion} to ${result.tenantId}`,
  );
  out(
    `  ${result.entities} records, ${result.teams} teams, ${result.services} services, ${result.onCallSchedules} on-call windows, ${result.scheduleRules} schedule rules, ${result.automationRules} automation rules`,
  );
  for (const [type, states] of Object.entries(result.byState)) {
    out(
      `  ${type}: ${Object.entries(states)
        .map(([s, n]) => `${s} ${n}`)
        .join(", ")}`,
    );
  }
  out("\nPersonas:");
  for (const p of result.personas) {
    out(
      `  ${p.personaId.padEnd(24)} ${p.role.padEnd(6)} ${(p.name ?? "(no name)").padEnd(22)} ${p.email ?? "(no email)"}  ${p.label}`,
    );
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const dir = resolvePackDir(env.DEMO_PACKS_DIR, args.packId);
  const pack = await loadPack(dir);

  if (args.command === "validate") {
    out(
      `${pack.manifest.id} v${pack.manifest.version} is valid: ${pack.plan.entities.length} entity plans, ${pack.manifest.personas.length} personas, ${pack.configSql.length} config files`,
    );
    return;
  }

  const tenantId = args.tenantId as string; // parseArgs requires --tenant for apply and verify
  if (args.command === "verify") {
    const checks = await verifyPack(pack, { tenantId });
    for (const c of checks) {
      out(
        c.ok
          ? `  ✓ ${c.name}`
          : `  ✗ ${c.name}\n      expected ${c.expected}\n      got      ${c.got}`,
      );
    }
    const failed = checks.filter((c) => !c.ok).length;
    out(
      `\n${checks.length - failed}/${checks.length} checks passed${failed ? `, ${failed} FAILED` : ""}`,
    );
    if (failed > 0) process.exitCode = 1;
    return;
  }

  await assertApplicableTenant(tenantId, pack.manifest.requiresModules);
  if (args.wipe) await wipeTenant(tenantId);
  const result = await applyPack(pack, {
    tenantId,
    personaUsers: args.personas,
  });
  if (args.grantRoles) await grantRoles(tenantId, result);
  printResult(result);
}

main()
  .then(() => process.exit(process.exitCode ?? 0))
  .catch((err: unknown) => {
    if (err instanceof PackLoadError) {
      console.error(`\n${err.message}:\n${formatIssues(err.issues)}`);
    } else if (err instanceof PackApplyError) {
      console.error(
        `\npack apply failed:\n${err.problems.map((p) => `  ${p}`).join("\n")}`,
      );
    } else {
      console.error(err);
    }
    process.exit(1);
  });
