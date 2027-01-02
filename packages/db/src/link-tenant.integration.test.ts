import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import postgres from "postgres";
import { linkTenant, parseLinkTenantArgs } from "./link-tenant.js";

describe("parseLinkTenantArgs", () => {
  it("reads the options", () => {
    expect(
      parseLinkTenantArgs(["--org", "123", "--operator", "me", "--name", "A"]),
    ).toEqual({ orgId: "123", operator: "me", name: "A", replace: false });
  });

  it.each([
    ["no organisation", [], "Usage"],
    ["no operator", ["--org", "1"], "Usage"],
    ["a name for an id", ["--org", "acme", "--operator", "me"], "digits only"],
    [
      "--replace without a tenant",
      ["--org", "1", "--operator", "me", "--replace"],
      "--replace needs --tenant",
    ],
    ["a placeholder", ["--org", "<id>", "--operator", "me"], "digits only"],
    ["a missing value", ["--org", "--replace"], "--org needs one value"],
    ["an option twice", ["--org", "1", "--org", "2"], "--org needs one value"],
    [
      "a wrong tenant id",
      ["--org", "1", "--operator", "me", "--tenant", "x"],
      "UUID",
    ],
    ["an unknown option", ["--force"], "Unknown option: --force"],
  ])("refuses %s", (_what, argv, message) => {
    expect(() => parseLinkTenantArgs(argv)).toThrow(message);
  });
});

// Runs wherever DATABASE_URL is set (CI's test job, pnpm test:db); skipped without it.
const url = process.env["DATABASE_URL"];

describe.skipIf(!url)("linkTenant on a real database", () => {
  const client = postgres(url ?? "", { max: 1 });
  const operator = "tester@example.com";
  const made: string[] = [];
  const org = (): string => `${Date.now()}${Math.floor(Math.random() * 1e6)}`;

  async function tenant(status = "active"): Promise<string> {
    const id = randomUUID();
    made.push(id);
    await client`INSERT INTO tenants (id, name, slug, status) VALUES (${id}, 'Before', ${id}, ${status})`;
    return id;
  }
  const read = async (
    id: string,
  ): Promise<{ name: string; zitadel_org_id: string | null } | undefined> =>
    (
      await client<
        { name: string; zitadel_org_id: string | null }[]
      >`SELECT name, zitadel_org_id FROM tenants WHERE id = ${id}`
    )[0];

  const audit = async (id: string): Promise<unknown[]> => [
    ...(await client`
      SELECT actor_id, actor_type, resource_type, resource_id, action, before_snapshot, after_snapshot, metadata
      FROM admin_audit_log WHERE tenant_id = ${id} ORDER BY created_at`),
  ];

  let id: string;
  beforeEach(async () => {
    id = await tenant();
  });
  afterAll(async () => {
    await client`DELETE FROM admin_audit_log WHERE tenant_id = ANY(${made}::uuid[])`;
    await client`DELETE FROM tenants WHERE id = ANY(${made}::uuid[])`;
    await client.end();
  });

  it("links and renames the tenant, and a second run changes nothing", async () => {
    const orgId = org();
    const args = {
      orgId,
      operator,
      name: "Acme",
      tenantId: id,
      replace: false,
    };
    await linkTenant(client, args);
    expect(await read(id)).toEqual({ name: "Acme", zitadel_org_id: orgId });

    await linkTenant(client, { operator, orgId, tenantId: id, replace: false });
    expect(await read(id)).toEqual({ name: "Acme", zitadel_org_id: orgId });
  });

  it("changes an existing link only with --replace", async () => {
    const [first, second] = [org(), org()];
    await linkTenant(client, {
      operator,
      orgId: first,
      tenantId: id,
      replace: false,
    });
    await expect(
      linkTenant(client, {
        operator,
        orgId: second,
        tenantId: id,
        replace: false,
      }),
    ).rejects.toThrow("--replace");
    expect((await read(id))?.zitadel_org_id).toBe(first);

    await linkTenant(client, {
      operator,
      orgId: second,
      tenantId: id,
      replace: true,
    });
    expect((await read(id))?.zitadel_org_id).toBe(second);
  });

  it("records who linked what, once per change", async () => {
    const [first, second] = [org(), org()];
    await linkTenant(client, {
      operator,
      orgId: first,
      name: "Acme",
      tenantId: id,
      replace: false,
    });
    await linkTenant(client, {
      operator,
      orgId: first,
      tenantId: id,
      replace: false,
    });
    await expect(
      linkTenant(client, {
        operator,
        orgId: second,
        tenantId: id,
        replace: false,
      }),
    ).rejects.toThrow("Nothing was changed");
    await linkTenant(client, {
      operator: "other@example.com",
      orgId: second,
      tenantId: id,
      replace: true,
    });

    const row = {
      actor_type: "system",
      resource_type: "tenant",
      resource_id: id,
      action: "updated",
      metadata: { event: "identity_org_linked" },
    };
    expect(await audit(id)).toEqual([
      {
        ...row,
        actor_id: "operator:tester@example.com",
        before_snapshot: { zitadelOrgId: null, name: "Before" },
        after_snapshot: { zitadelOrgId: first, name: "Acme" },
      },
      {
        ...row,
        actor_id: "operator:other@example.com",
        before_snapshot: { zitadelOrgId: first, name: "Acme" },
        after_snapshot: { zitadelOrgId: second, name: "Acme" },
      },
    ]);
  });

  it("changes nothing when the record cannot be written", async () => {
    // Postgres refuses a NUL character, which only the audit row would hold.
    await expect(
      linkTenant(client, {
        operator: "a\u0000b",
        orgId: org(),
        tenantId: id,
        replace: false,
      }),
    ).rejects.toThrow();
    expect((await read(id))?.zitadel_org_id).toBeNull();
  });

  // This is also what keeps the platform operators' organisation out of other tenants: PLATFORM_ORG_ID is the id of
  // their tenant, not of their Zitadel organisation, so there is nothing to compare --org with.
  it("never takes an organisation from another tenant, not even with --replace", async () => {
    const orgId = org();
    const other = await tenant();
    await linkTenant(client, {
      operator,
      orgId,
      tenantId: other,
      replace: false,
    });
    await expect(
      linkTenant(client, { operator, orgId, tenantId: id, replace: true }),
    ).rejects.toThrow(`already linked to tenant ${other}`);
    expect((await read(id))?.zitadel_org_id).toBeNull();
  });

  it("asks which tenant when there are several", async () => {
    await tenant();
    await expect(
      linkTenant(client, { operator, orgId: org(), replace: false }),
    ).rejects.toThrow(/more than one tenant[\s\S]*--tenant/);
  });

  it("refuses a tenant that does not exist or is not active", async () => {
    await expect(
      linkTenant(client, {
        operator,
        orgId: org(),
        tenantId: randomUUID(),
        replace: false,
      }),
    ).rejects.toThrow("There is no tenant");
    const suspended = await tenant("suspended");
    await expect(
      linkTenant(client, {
        operator,
        orgId: org(),
        tenantId: suspended,
        replace: false,
      }),
    ).rejects.toThrow("is suspended");
  });
});
