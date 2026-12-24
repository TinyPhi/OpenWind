/**
 * Tenant isolation for registered_services (#1473 PR 1, migration 0187).
 *
 * - RLS is enabled and forced; app_user under one tenant's context cannot read,
 *   insert, update, or delete another tenant's row.
 * - api_keys CHECK constraint enforces key_kind / service_id / oidc_client_id pairing.
 *
 * Requires a live Postgres instance (docker compose up -d).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq, inArray, sql } from "drizzle-orm";
import {
  db,
  tenants,
  apiKeys,
  registeredServices,
  withTenantContext,
} from "@platform/db";

const TENANT_A = "aaaaaaaa-1473-4000-a000-000000000001";
const TENANT_B = "bbbbbbbb-1473-4000-b000-000000000002";

const t = registeredServices;
let serviceAId = "";
let serviceBId = "";

beforeAll(async () => {
  await db.insert(tenants).values([
    {
      id: TENANT_A,
      name: "Registered Services Isolation A",
      slug: `registered-services-isolation-a-${TENANT_A}`,
    },
    {
      id: TENANT_B,
      name: "Registered Services Isolation B",
      slug: `registered-services-isolation-b-${TENANT_B}`,
    },
  ]);
  const inserted = await db
    .insert(t)
    .values([
      {
        tenantId: TENANT_A,
        name: "Service A",
        contactEmail: "ops-a@example.com",
        status: "active",
      },
      {
        tenantId: TENANT_B,
        name: "Service B",
        contactEmail: "ops-b@example.com",
        status: "active",
      },
    ])
    .returning({ id: t.id, tenantId: t.tenantId });
  serviceAId = inserted.find((r) => r.tenantId === TENANT_A)?.id ?? "";
  serviceBId = inserted.find((r) => r.tenantId === TENANT_B)?.id ?? "";
});

afterAll(async () => {
  await db
    .delete(apiKeys)
    .where(inArray(apiKeys.tenantId, [TENANT_A, TENANT_B]));
  await db.delete(t).where(inArray(t.tenantId, [TENANT_A, TENANT_B]));
  await db.delete(tenants).where(inArray(tenants.id, [TENANT_A, TENANT_B]));
});

describe("registered_services — RLS is forced", () => {
  it("has row level security enabled and forced", async () => {
    const [row] = await db.execute<{ enabled: boolean; forced: boolean }>(sql`
      SELECT relrowsecurity AS enabled, relforcerowsecurity AS forced
      FROM pg_class WHERE relname = 'registered_services'`);
    expect(row).toEqual({ enabled: true, forced: true });
  });
});

describe("registered_services — cross-tenant READ isolation", () => {
  it("Tenant A cannot read Tenant B's registered service", async () => {
    const rows = await withTenantContext(TENANT_A, (tx) =>
      tx
        .select({ id: t.id, name: t.name })
        .from(t)
        .where(eq(t.tenantId, TENANT_B)),
    );
    expect(rows).toHaveLength(0);
  });

  it("Tenant A reads only its own registered service", async () => {
    const rows = await withTenantContext(TENANT_A, (tx) =>
      tx
        .select({ name: t.name, contactEmail: t.contactEmail })
        .from(t)
        .where(eq(t.tenantId, TENANT_A)),
    );
    expect(rows).toEqual([
      { name: "Service A", contactEmail: "ops-a@example.com" },
    ]);
  });
});

describe("registered_services — cross-tenant WRITE isolation", () => {
  it("Tenant A cannot insert a service tagged with Tenant B", async () => {
    await expect(
      withTenantContext(TENANT_A, (tx) =>
        tx.insert(t).values({
          tenantId: TENANT_B,
          name: "Spoofed Service",
          contactEmail: "spoof@example.com",
          status: "active",
        }),
      ),
    ).rejects.toBeTruthy();
  });

  it("Tenant A cannot update Tenant B's service", async () => {
    await withTenantContext(TENANT_A, (tx) =>
      tx.update(t).set({ status: "disabled" }).where(eq(t.tenantId, TENANT_B)),
    );
    const [row] = await db
      .select({ status: t.status })
      .from(t)
      .where(eq(t.tenantId, TENANT_B));
    expect(row?.status).toBe("active");
  });

  it("Tenant A cannot delete Tenant B's service", async () => {
    await withTenantContext(TENANT_A, (tx) =>
      tx.delete(t).where(eq(t.tenantId, TENANT_B)),
    );
    const rows = await db
      .select({ id: t.id })
      .from(t)
      .where(eq(t.tenantId, TENANT_B));
    expect(rows).toHaveLength(1);
  });
});

describe("registered_services — name uniqueness index", () => {
  it("rejects an active case-insensitive/trimmed name collision within the same tenant", async () => {
    await expect(
      db.insert(t).values({
        tenantId: TENANT_A,
        name: "  service a  ",
        contactEmail: "dup@example.com",
        status: "active",
      }),
    ).rejects.toBeTruthy();
  });

  it("allows reusing a name after the existing service is disabled", async () => {
    const [first] = await db
      .insert(t)
      .values({
        tenantId: TENANT_A,
        name: "Reusable Service",
        contactEmail: "first@example.com",
        status: "active",
      })
      .returning({ id: t.id });
    expect(first).toBeDefined();
    await db.update(t).set({ status: "disabled" }).where(eq(t.id, first!.id));
    const [second] = await db
      .insert(t)
      .values({
        tenantId: TENANT_A,
        name: "reusable service",
        contactEmail: "second@example.com",
        status: "active",
      })
      .returning({ id: t.id });
    expect(second).toBeDefined();
    expect(second?.id).not.toBe(first?.id);
  });
});

describe("registered_services — source slug", () => {
  it("allows the same source_slug in Tenant A and Tenant B", async () => {
    const [a] = await db
      .insert(t)
      .values({
        tenantId: TENANT_A,
        name: "Slug Service A",
        sourceSlug: "assetflow",
        contactEmail: "slug-a@example.com",
        status: "active",
      })
      .returning({ id: t.id });
    const [b] = await db
      .insert(t)
      .values({
        tenantId: TENANT_B,
        name: "Slug Service B",
        sourceSlug: "assetflow",
        contactEmail: "slug-b@example.com",
        status: "active",
      })
      .returning({ id: t.id });
    expect(a?.id).toBeTruthy();
    expect(b?.id).toBeTruthy();
  });

  it("rejects a second active service in the same tenant with the same source_slug", async () => {
    await expect(
      db.insert(t).values({
        tenantId: TENANT_A,
        name: "Slug Collision Active",
        sourceSlug: "assetflow",
        contactEmail: "slug-dup@example.com",
        status: "active",
      }),
    ).rejects.toBeTruthy();
  });

  it("keeps source_slug reserved after the holder is disabled", async () => {
    const [holder] = await db
      .insert(t)
      .values({
        tenantId: TENANT_A,
        name: "Reserved Slug Holder",
        sourceSlug: "reserved-slug",
        contactEmail: "reserved@example.com",
        status: "active",
      })
      .returning({ id: t.id });
    expect(holder).toBeDefined();
    await db.update(t).set({ status: "disabled" }).where(eq(t.id, holder!.id));
    await expect(
      db.insert(t).values({
        tenantId: TENANT_A,
        name: "Reserved Slug Replacement",
        sourceSlug: "reserved-slug",
        contactEmail: "reserved-new@example.com",
        status: "active",
      }),
    ).rejects.toBeTruthy();
  });

  it("rejects malformed source_slug values via CHECK constraint", async () => {
    for (const badSlug of ["Bad_Slug", "", "a".repeat(65)]) {
      await expect(
        db.insert(t).values({
          tenantId: TENANT_A,
          name: `Bad Slug ${badSlug.length}`,
          sourceSlug: badSlug,
          contactEmail: "bad-slug@example.com",
          status: "active",
        }),
      ).rejects.toBeTruthy();
    }
  });

  it("allows multiple services with NULL source_slug in the same tenant", async () => {
    const rows = await db
      .insert(t)
      .values([
        {
          tenantId: TENANT_A,
          name: "Null Slug One",
          sourceSlug: null,
          contactEmail: "null-slug-1@example.com",
          status: "active",
        },
        {
          tenantId: TENANT_A,
          name: "Null Slug Two",
          sourceSlug: null,
          contactEmail: "null-slug-2@example.com",
          status: "active",
        },
      ])
      .returning({ id: t.id });
    expect(rows).toHaveLength(2);
  });
});

describe("api_keys — service key CHECK constraint and composite FK", () => {
  it("rejects key_kind = 'service' with NULL service_id", async () => {
    await expect(
      db.insert(apiKeys).values({
        tenantId: TENANT_A,
        name: "invalid-null-service",
        keyHash: "hash-invalid-null-service-1473",
        keyKind: "service",
        serviceId: null,
      }),
    ).rejects.toBeTruthy();
  });

  it("rejects key_kind = 'service' with non-NULL oidc_client_id", async () => {
    await expect(
      db.insert(apiKeys).values({
        tenantId: TENANT_A,
        name: "invalid-service-oidc",
        keyHash: "hash-invalid-service-oidc-1473",
        keyKind: "service",
        serviceId: serviceAId,
        oidcClientId: "unexpected-oidc-client",
      }),
    ).rejects.toBeTruthy();
  });

  it("rejects key_kind = 'service' with non-NULL external_issuer or external_org_id", async () => {
    await expect(
      db.insert(apiKeys).values({
        tenantId: TENANT_A,
        name: "invalid-service-external-issuer",
        keyHash: "hash-invalid-service-external-issuer-1473",
        keyKind: "service",
        serviceId: serviceAId,
        externalIssuer: "https://external.example.com",
      }),
    ).rejects.toBeTruthy();
    await expect(
      db.insert(apiKeys).values({
        tenantId: TENANT_A,
        name: "invalid-service-external-org",
        keyHash: "hash-invalid-service-external-org-1473",
        keyKind: "service",
        serviceId: serviceAId,
        externalOrgId: "ext-org-1",
      }),
    ).rejects.toBeTruthy();
  });

  it("rejects key_kind = 'partner' with non-NULL service_id", async () => {
    await expect(
      db.insert(apiKeys).values({
        tenantId: TENANT_A,
        name: "invalid-partner-service",
        keyHash: "hash-invalid-partner-service-1473",
        keyKind: "partner",
        serviceId: serviceAId,
      }),
    ).rejects.toBeTruthy();
  });

  it("rejects a cross-tenant service_id via composite FK api_keys_tenant_service_fk", async () => {
    await expect(
      db.insert(apiKeys).values({
        tenantId: TENANT_A,
        name: "cross-tenant-service-key",
        keyHash: "hash-cross-tenant-service-key-1473",
        keyKind: "service",
        serviceId: serviceBId,
      }),
    ).rejects.toBeTruthy();
  });
});
