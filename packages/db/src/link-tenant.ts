import type postgres from "postgres";

/** A message for the operator: safe to print as it is. */
export class LinkTenantError extends Error {}

export interface LinkTenantArgs {
  orgId: string;
  name?: string;
  tenantId?: string;
  replace: boolean;
}

export const LINK_TENANT_USAGE =
  'Usage: --org <Zitadel organisation id> [--name "<your organisation>"] [--tenant <tenant id>] [--replace]';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function parseLinkTenantArgs(argv: string[]): LinkTenantArgs {
  const values = new Map<string, string>();
  let replace = false;
  for (let i = 0; i < argv.length; i++) {
    const option = argv[i] ?? "";
    if (option === "--replace") {
      replace = true;
      continue;
    }
    if (!["--org", "--name", "--tenant"].includes(option)) {
      throw new LinkTenantError(
        `Unknown option: ${option}\n${LINK_TENANT_USAGE}`,
      );
    }
    const value = argv[++i]?.trim() ?? "";
    if (value === "" || value.startsWith("--") || values.has(option)) {
      throw new LinkTenantError(
        `${option} needs one value\n${LINK_TENANT_USAGE}`,
      );
    }
    values.set(option, value);
  }

  const orgId = values.get("--org");
  if (!orgId) throw new LinkTenantError(LINK_TENANT_USAGE);
  if (!/^\d+$/.test(orgId)) {
    throw new LinkTenantError(
      "--org must be the organisation's id from the Zitadel console: digits only, not its name or domain",
    );
  }
  const tenantId = values.get("--tenant");
  if (tenantId && !UUID.test(tenantId)) {
    throw new LinkTenantError("--tenant must be a tenant id (a UUID)");
  }
  const name = values.get("--name");
  return {
    orgId,
    replace,
    ...(name ? { name } : {}),
    ...(tenantId ? { tenantId } : {}),
  };
}

interface TenantRow {
  id: string;
  name: string;
  status: string;
  zitadel_org_id: string | null;
}

/**
 * Links a tenant to a Zitadel organisation: everyone who signs in from that organisation gets into that tenant.
 * Needs the migration role: the application's own role may read tenants but not change them.
 */
export async function linkTenant(
  client: postgres.Sql,
  args: LinkTenantArgs,
): Promise<string> {
  return client.begin(async (tx) => {
    const found = args.tenantId
      ? await tx<TenantRow[]>`
          SELECT id, name, status, zitadel_org_id FROM tenants
          WHERE id = ${args.tenantId} FOR UPDATE`
      : await tx<TenantRow[]>`
          SELECT id, name, status, zitadel_org_id FROM tenants
          WHERE NOT is_sandbox AND status = 'active' ORDER BY created_at FOR UPDATE`;
    const tenant = found[0];
    if (!tenant) {
      throw new LinkTenantError(
        args.tenantId
          ? `There is no tenant ${args.tenantId}`
          : "There is no active tenant: run setup first",
      );
    }
    if (found.length > 1) {
      const list = found.map((t) => `  ${t.id}  ${t.name}`).join("\n");
      throw new LinkTenantError(
        `There is more than one tenant. Choose one with --tenant:\n${list}`,
      );
    }
    if (tenant.status !== "active") {
      throw new LinkTenantError(
        `Tenant ${tenant.id} is ${tenant.status}, not active`,
      );
    }

    const [other] = await tx<TenantRow[]>`
      SELECT id, name, status, zitadel_org_id FROM tenants
      WHERE zitadel_org_id = ${args.orgId} AND id <> ${tenant.id}`;
    if (other) {
      throw new LinkTenantError(
        `Organisation ${args.orgId} is already linked to tenant ${other.id} (${other.name}). Nothing was changed.`,
      );
    }
    const current = tenant.zitadel_org_id;
    if (current && current !== args.orgId && !args.replace) {
      throw new LinkTenantError(
        `Tenant ${tenant.id} (${tenant.name}) is linked to organisation ${current}. Nothing was changed.\n` +
          "Its people could no longer sign in. Add --replace if you want that.",
      );
    }

    const name = args.name ?? tenant.name;
    await tx`
      UPDATE tenants SET zitadel_org_id = ${args.orgId}, name = ${name}, updated_at = now()
      WHERE id = ${tenant.id}`;
    return `Tenant ${tenant.id} (${name}) is linked to Zitadel organisation ${args.orgId}.`;
  });
}
