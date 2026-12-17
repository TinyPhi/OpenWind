/**
 * The identity cleanup command, as a function that returns its exit code (cli.ts only passes that
 * code to process.exit). A separate module so a test can see the code: an `exit(0)` at the end of a
 * script overrides a `process.exitCode` set earlier, which hid a failed audit write from callers.
 */
import {
  deleteTenantIdentityOrg,
  IdentityCleanupError,
  listOutstandingIdentityCleanups,
} from "./identity-cleanup.js";

export interface CliIo {
  out(line: string): void;
  err(line: string): void;
}

const USAGE = [
  "usage:",
  "  identity:outstanding",
  "  identity:delete-org --tenant <uuid> --org <zitadel org id> --operator <your e-mail or handle>",
].join("\n");

function flag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

/** 0 done, 1 failed or done without its audit row, 2 usage. */
export async function runIdentityCli(
  argv: string[],
  io: CliIo,
): Promise<number> {
  const [command, ...rest] = argv;
  try {
    if (command === "outstanding") {
      const rows = await listOutstandingIdentityCleanups();
      if (rows.length === 0) {
        io.out("No purged tenant has a Zitadel organisation left.");
        return 0;
      }
      io.out(
        "Purged tenants whose Zitadel organisation is still there (name, e-mail and phone of its users included):\n",
      );
      for (const r of rows) {
        io.out(
          `  ${r.tenantId}  org ${r.zitadelOrgId}  ${r.isSandbox ? "sandbox  " : ""}${r.name}  (purged ${r.purgedAt.toISOString().slice(0, 10)})`,
        );
      }
      io.out(
        "\nCheck the organisation is OpenWind's to delete (not a customer-run Zitadel), then:\n  pnpm identity:delete-org --tenant <uuid> --org <org id> --operator <your e-mail or handle>",
      );
      return 0;
    }
    if (command === "delete-org") {
      const tenantId = flag(rest, "--tenant");
      const confirmOrgId = flag(rest, "--org");
      const operator = flag(rest, "--operator");
      if (
        !tenantId ||
        !confirmOrgId ||
        !operator ||
        operator.startsWith("--")
      ) {
        io.err(USAGE);
        return 2;
      }
      const result = await deleteTenantIdentityOrg({
        tenantId,
        confirmOrgId,
        operator,
      });
      io.out(
        `Deleted Zitadel organisation ${result.zitadelOrgId} of tenant ${result.tenantId}.\nZitadel's event history keeps the earlier profile values; see docs/specs/tenant-purge-identity-cleanup.md.`,
      );
      if (!result.auditWritten) {
        io.err(
          `\nThe organisation is deleted and recorded on the tenant, but its AUDIT ROW COULD NOT BE WRITTEN.\nRecord it by hand: tenant ${result.tenantId}, organisation ${result.zitadelOrgId}, deleted by ${operator}.`,
        );
        return 1;
      }
      return 0;
    }
  } catch (err: unknown) {
    if (err instanceof IdentityCleanupError) {
      io.err(`\n${err.code}: ${err.message}`);
    } else {
      io.err(String(err));
    }
    return 1;
  }
  io.err(USAGE);
  return 2;
}
