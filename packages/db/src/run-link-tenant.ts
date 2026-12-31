// Links a tenant to its Zitadel organisation. In production nobody can sign in before that.
//   tsx src/run-link-tenant.ts --org <organisation id> --name "<your organisation>" --operator <your e-mail or handle>
// Steps: docs/choose-your-services.md. The rules are in link-tenant.ts.
// Standalone CLI: direct process.env access is intentional (@platform/config needs every app setting).
/* eslint-disable no-restricted-syntax */

import postgres from "postgres";
import {
  LinkTenantError,
  linkTenant,
  parseLinkTenantArgs,
} from "./link-tenant.js";

async function main(): Promise<void> {
  const args = parseLinkTenantArgs(process.argv.slice(2));
  const url = process.env["MIGRATION_DATABASE_URL"];
  if (!url) throw new LinkTenantError("MIGRATION_DATABASE_URL is not set");
  const client = postgres(url, { max: 1 });
  try {
    process.stdout.write(`${await linkTenant(client, args)}\n`);
  } finally {
    await client.end();
  }
}

main().catch((err: unknown) => {
  // A driver error can carry the connection's details, so only its message is printed.
  process.stderr.write(
    `${err instanceof Error ? err.message : "Unknown error"}\n`,
  );
  process.exitCode = 1;
});
