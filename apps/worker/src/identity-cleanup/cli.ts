/**
 * Identity cleanup after a tenant purge (#1265).
 *
 *   pnpm identity:outstanding
 *   pnpm identity:delete-org --tenant <uuid> --org <zitadel org id>
 *
 * `--org` is the confirmation: type the organisation id the list shows for that tenant. The command
 * deletes the organisation in Zitadel, which is irreversible, and runs only for a purged tenant.
 * Needs the same Zitadel provisioning credential the sandbox delete uses.
 */
import { userInfo } from "node:os";
import {
  deleteTenantIdentityOrg,
  IdentityCleanupError,
  listOutstandingIdentityCleanups,
} from "./identity-cleanup.js";

function out(line: string): void {
  process.stdout.write(`${line}\n`);
}

function usage(): never {
  console.error(
    [
      "usage:",
      "  identity:outstanding",
      "  identity:delete-org --tenant <uuid> --org <zitadel org id>",
    ].join("\n"),
  );
  process.exit(2);
}

function flag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  if (command === "outstanding") {
    const rows = await listOutstandingIdentityCleanups();
    if (rows.length === 0) {
      out("No purged tenant has a Zitadel organisation left.");
      return;
    }
    out(
      "Purged tenants whose Zitadel organisation is still there (name, e-mail and phone of its users included):\n",
    );
    for (const r of rows) {
      out(
        `  ${r.tenantId}  org ${r.zitadelOrgId}  ${r.isSandbox ? "sandbox  " : ""}${r.name}  (purged ${r.purgedAt.toISOString().slice(0, 10)})`,
      );
    }
    out(
      "\nCheck the organisation is OpenWind's to delete (not a customer-run Zitadel), then:\n  pnpm identity:delete-org --tenant <uuid> --org <org id>",
    );
    return;
  }
  if (command === "delete-org") {
    const tenantId = flag(rest, "--tenant");
    const confirmOrgId = flag(rest, "--org");
    if (!tenantId || !confirmOrgId) usage();
    const result = await deleteTenantIdentityOrg({
      tenantId,
      confirmOrgId,
      operator: userInfo().username,
    });
    out(
      `Deleted Zitadel organisation ${result.zitadelOrgId} of tenant ${result.tenantId}.\nZitadel's event history keeps the earlier profile values; see docs/specs/tenant-purge-identity-cleanup.md.`,
    );
    return;
  }
  usage();
}

main()
  .then(() => process.exit(0))
  .catch((err: unknown) => {
    if (err instanceof IdentityCleanupError) {
      console.error(`\n${err.code}: ${err.message}`);
    } else {
      console.error(err);
    }
    process.exit(1);
  });
