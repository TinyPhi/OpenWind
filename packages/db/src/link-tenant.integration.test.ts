import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import postgres from "postgres";
import { linkTenant, parseLinkTenantArgs } from "./link-tenant.js";

describe("parseLinkTenantArgs", () => {
  it("reads the options", () => {
    expect(parseLinkTenantArgs(["--org", "123", "--name", "Acme"])).toEqual({
      orgId: "123",
      name: "Acme",
      replace: false,
    });
  });

  it.each([
    ["no organisation", [], "Usage"],
    ["a name instead of an id", ["--org", "acme"], "digits only"],
    ["a placeholder", ["--org", "<organisation id>"], "digits only"],
    ["a missing value", ["--org", "--replace"], "--org needs one value"],
    ["an option twice", ["--org", "1", "--org", "2"], "--org needs one value"],
    ["a wrong tenant id", ["--org", "1", "--tenant", "x"], "UUID"],
    ["an unknown option", ["--force"], "Unknown option: --force"],
  ])("refuses %s", (_what, argv, message) => {
    expect(() => parseLinkTenantArgs(argv)).toThrow(message);
  });
});

// Runs wherever DATABASE_URL is set (CI's test job, pnpm test:db); skipped without it.
const url = process.env["DATABASE_URL"];

describe.skipIf(!url)("linkTenant on a real database", () => {
  const client = postgres(url ?? "", { max: 1 });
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

  let id: string;
  beforeEach(async () => {
    id = await tenant();
  });
  afterAll(async () => {
    await client`DELETE FROM tenants WHERE id = ANY(${made}::uuid[])`;
    await client.end();
  });

  it("links and renames the tenant, and a second run changes nothing", async () => {
    const orgId = org();
    const args = { orgId, name: "Acme", tenantId: id, replace: false };
    await linkTenant(client, args);
    expect(await read(id)).toEqual({ name: "Acme", zitadel_org_id: orgId });

    await linkTenant(client, { orgId, tenantId: id, replace: false });
    expect(await read(id)).toEqual({ name: "Acme", zitadel_org_id: orgId });
  });

  it("changes an existing link only with --replace", async () => {
    const [first, second] = [org(), org()];
    await linkTenant(client, { orgId: first, tenantId: id, replace: false });
    await expect(
      linkTenant(client, { orgId: second, tenantId: id, replace: false }),
    ).rejects.toThrow("--replace");
    expect((await read(id))?.zitadel_org_id).toBe(first);

    await linkTenant(client, { orgId: second, tenantId: id, replace: true });
    expect((await read(id))?.zitadel_org_id).toBe(second);
  });

  it("never takes an organisation from another tenant, not even with --replace", async () => {
    const orgId = org();
    const other = await tenant();
    await linkTenant(client, { orgId, tenantId: other, replace: false });
    await expect(
      linkTenant(client, { orgId, tenantId: id, replace: true }),
    ).rejects.toThrow(`already linked to tenant ${other}`);
    expect((await read(id))?.zitadel_org_id).toBeNull();
  });

  it("asks which tenant when there are several", async () => {
    await tenant();
    await expect(
      linkTenant(client, { orgId: org(), replace: false }),
    ).rejects.toThrow(/more than one tenant[\s\S]*--tenant/);
  });

  it("refuses a tenant that does not exist or is not active", async () => {
    await expect(
      linkTenant(client, {
        orgId: org(),
        tenantId: randomUUID(),
        replace: false,
      }),
    ).rejects.toThrow("There is no tenant");
    const suspended = await tenant("suspended");
    await expect(
      linkTenant(client, { orgId: org(), tenantId: suspended, replace: false }),
    ).rejects.toThrow("is suspended");
  });
});
