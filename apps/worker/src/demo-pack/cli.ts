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
import { installedModuleSlugs } from "../installed-modules.js";
import { grantPersonaRoles, type GrantOutcome } from "./grant-roles.js";
import { listStalePackOwners, reassignPackOwner } from "./owner-reassign.js";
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
  command: "validate" | "apply" | "verify" | "stale-owners" | "reassign-owner";
  packId?: string | undefined;
  tenantId?: string | undefined;
  ownerUserId?: string | undefined;
  toUserId?: string | undefined;
  actorSub?: string | undefined;
  dryRun: boolean;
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
      "  demo:apply <pack-id> --tenant <uuid> --owner <userId> --actor <sub/email> [--dry-run]   (solution mode)",
      "  demo:verify <pack-id> --tenant <uuid>",
      "  demo:stale-owners --tenant <uuid> [--pack <pack-id>]",
      "  demo:reassign-owner <pack-id> --tenant <uuid> --to <userId> --actor <sub/email> [--dry-run]",
    ].join("\n"),
  );
  process.exit(2);
}

function parseArgs(argv: string[]): Args {
  const [command, maybePackId, ...restFromPack] = argv;
  if (
    command !== "validate" &&
    command !== "apply" &&
    command !== "verify" &&
    command !== "stale-owners" &&
    command !== "reassign-owner"
  ) {
    usage();
  }
  const hasPositionalPack = command !== "stale-owners";
  const packId =
    hasPositionalPack && maybePackId && !maybePackId.startsWith("--")
      ? maybePackId
      : undefined;
  if (hasPositionalPack && !packId) usage();
  const rest = hasPositionalPack
    ? restFromPack
    : maybePackId
      ? [maybePackId, ...restFromPack]
      : [];
  const args: Args = {
    command,
    packId,
    dryRun: false,
    personas: {},
    wipe: false,
    grantRoles: false,
  };
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i];
    if (flag === "--tenant") args.tenantId = rest[++i];
    else if (flag === "--pack" && command === "stale-owners")
      args.packId = rest[++i];
    else if (flag === "--owner") args.ownerUserId = rest[++i];
    else if (flag === "--to") args.toUserId = rest[++i];
    else if (flag === "--actor") args.actorSub = rest[++i];
    else if (flag === "--dry-run") args.dryRun = true;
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
  const installed = installedModuleSlugs(config);
  if (installed.length > 0) {
    throw new PackApplyError([
      `--wipe refused: this sandbox has core modules installed (${installed.join(", ")}) and reset would reseed their sample data. Create the sandbox with "Include the standard business modules" unticked.`,
    ]);
  }
  // Imported on demand: the module starts a BullMQ worker when loaded, which only a wipe needs.
  const reset = await import("../sandbox-reset-worker.js");
  try {
    await reset.processSandboxResetJob({
      // skipPack: this command applies the pack itself right after the wipe.
      data: { tenantId, requestedBy: "demo-pack-cli", skipPack: true },
    });
  } finally {
    await reset.stopSandboxResetWorker();
  }
}

async function grantRoles(
  tenantId: string,
  result: ApplyResult,
): Promise<GrantOutcome> {
  const [tenant] = await db
    .select({ orgId: tenants.zitadelOrgId })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .limit(1);
  return grantPersonaRoles(
    tenant?.orgId ?? null,
    result.personas,
    ensureSandboxUserRoles,
    out,
  );
}

function printResult(result: ApplyResult): void {
  const verb = result.dryRun
    ? "Dry-run for"
    : result.skipped
      ? "Skipped (already applied)"
      : "Applied";
  out(
    `\n${verb} ${result.packId} v${result.packVersion} to ${result.tenantId}`,
  );
  if (result.mode === "solution") {
    if (result.plannedChanges && result.plannedChanges.length > 0) {
      out("Planned changes:");
      for (const c of result.plannedChanges) {
        out(`  ${c.action.toUpperCase()} ${c.kind}: ${c.name}`);
      }
    }
    if (result.refusedEdits && result.refusedEdits.length > 0) {
      out("Refused (tenant-edited rows left unchanged):");
      for (const r of result.refusedEdits) {
        out(`  SKIP ${r.kind}: ${r.name} — ${r.reason}`);
      }
      if (result.dryRun) {
        out(
          "  A real apply would be refused at this point and roll back: none of this version, config SQL included, would be written.",
        );
      }
    }
    if (result.skippedRows && result.skippedRows.length > 0) {
      out("Skipped (archived or deleted by the tenant, not recreated):");
      for (const r of result.skippedRows) {
        out(`  SKIP ${r.kind}: ${r.name}`);
      }
    }
    if (result.orphanedRows && result.orphanedRows.length > 0) {
      out("No longer in this version (left unchanged, still managed):");
      for (const r of result.orphanedRows) {
        out(`  ORPHANED ${r.kind}: ${r.name}`);
      }
    }
    if (result.outboundActions && result.outboundActions.length > 0) {
      out("Declared outbound actions:");
      for (const a of result.outboundActions) out(`  ${a}`);
    }
    if (result.configPreview && result.configPreview.length > 0) {
      out("Config SQL (run, then rolled back):");
      for (const f of result.configPreview) {
        out(`  ${f.file}${f.tables.length === 0 ? ": no rows changed" : ""}`);
        for (const t of f.tables) {
          out(
            `    ${t.table}: +${t.inserted} inserted, ~${t.updated} updated, -${t.deleted} deleted`,
          );
        }
      }
    }
    return;
  }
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
  if (args.command === "stale-owners") {
    const tenantId = args.tenantId as string; // parseArgs requires --tenant
    const report = await listStalePackOwners({
      tenantId,
      ...(args.packId ? { packId: args.packId } : {}),
    });
    if (report.staleRows.length === 0) {
      out(
        `No stale pack owners found for tenant ${tenantId}${args.packId ? ` (pack ${args.packId})` : ""}.`,
      );
      return;
    }
    out(
      `Found ${report.staleRows.length} pack-managed schedule rule(s) with stale owners for tenant ${tenantId}:`,
    );
    for (const row of report.staleRows) {
      out(
        `  [${row.packId}] ${row.kind}: ${row.name} (${row.ruleId}) — owner=${row.currentOwner} reason=${row.reason}${row.assignedToMatchesOwner ? " (template.assignedTo matches)" : ""}`,
      );
    }
    process.exitCode = 1;
    return;
  }

  if (args.command === "reassign-owner") {
    const tenantId = args.tenantId as string; // parseArgs requires --tenant
    const packId = args.packId as string; // parseArgs requires <pack-id>
    if (!args.toUserId) {
      throw new PackApplyError(["reassign-owner requires --to <userId>"]);
    }
    if (!args.actorSub) {
      throw new PackApplyError(["reassign-owner requires --actor <sub/email>"]);
    }
    const result = await reassignPackOwner({
      tenantId,
      packId,
      toUserId: args.toUserId,
      actorSub: args.actorSub,
      dryRun: args.dryRun,
    });
    const verb = result.dryRun ? "Dry-run reassign for" : "Reassigned";
    out(
      `${verb} ${result.reassignedCount} schedule rule(s) in ${result.packId} for tenant ${result.tenantId} -> ${result.toUserId} (${result.assignedToUpdatedCount} template.assignedTo updated).`,
    );
    for (const r of result.rules) {
      out(
        `  ${r.name} (${r.ruleId}): ${r.fromOwner} (${r.reason}) -> ${result.toUserId}${r.updatedAssignedTo ? " [assignedTo updated]" : ""}${r.updatedHash ? " [hash updated]" : ""}`,
      );
    }
    return;
  }

  const packId = args.packId as string; // parseArgs requires <pack-id> for validate/apply/verify
  const dir = resolvePackDir(env.DEMO_PACKS_DIR, packId);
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

  if (pack.manifest.mode === "solution") {
    if (args.wipe) {
      throw new PackApplyError(["--wipe is not allowed for solution packs"]);
    }
    if (args.grantRoles) {
      throw new PackApplyError([
        "--grant-roles is not allowed for solution packs",
      ]);
    }
    if (!args.ownerUserId) {
      throw new PackApplyError(["solution packs require --owner <userId>"]);
    }
    if (!args.actorSub) {
      throw new PackApplyError(["solution packs require --actor <sub/email>"]);
    }
  }

  await assertApplicableTenant(
    tenantId,
    pack.manifest.requiresModules,
    pack.manifest.mode,
  );
  if (args.wipe) await wipeTenant(tenantId);
  const result = await applyPack(pack, {
    tenantId,
    personaUsers: args.personas,
    ...(args.ownerUserId !== undefined
      ? { ownerUserId: args.ownerUserId }
      : {}),
    ...(args.actorSub !== undefined ? { actorSub: args.actorSub } : {}),
    dryRun: args.dryRun,
  });
  const grants = args.grantRoles ? await grantRoles(tenantId, result) : null;
  printResult(result);
  if (grants?.summary) {
    console.error(grants.summary);
    process.exitCode = 1;
  }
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
