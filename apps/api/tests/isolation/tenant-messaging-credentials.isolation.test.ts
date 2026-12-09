/**
 * Tenant isolation for tenant_messaging_credentials (ADR-025 Decision 6, migration 0174).
 *
 * - RLS is enabled and forced; app_user under one tenant's context cannot read, insert,
 *   update or delete another tenant's row.
 * - app_user has no SELECT on api_key_ciphertext; only messaging_credential_reader (the one
 *   decrypting helper's role) can read it, and only for the tenant in context.
 *
 * Requires a live Postgres instance (docker compose up -d).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  db,
  tenants,
  tenantMessagingCredentials,
  withTenantContext,
  withMessagingCredentialReadContext,
} from "@platform/db";

const TENANT_A = "aaaaaaaa-0174-4000-a000-000000000001";
const TENANT_B = "bbbbbbbb-0174-4000-b000-000000000002";
// Placeholders, not real ciphertext: these tests only check who can read the column.
const CIPHERTEXT_A = ["fixture", "ciphertext", "a"].join("-");
const CIPHERTEXT_B = ["fixture", "ciphertext", "b"].join("-");

const t = tenantMessagingCredentials;
// Postgres "permission denied" (42501). Drizzle wraps the error, so the code
// is on `.cause`, as in the other isolation tests.
const PERMISSION_DENIED = "42501";

function senderOf(tenantId: string) {
  return db
    .select({ senderNumber: t.senderNumber })
    .from(t)
    .where(and(eq(t.tenantId, tenantId), eq(t.provider, "nms")));
}

beforeAll(async () => {
  await db.insert(tenants).values([
    {
      id: TENANT_A,
      name: "Messaging Credentials Isolation A",
      slug: `messaging-cred-isolation-a-${TENANT_A}`,
    },
    {
      id: TENANT_B,
      name: "Messaging Credentials Isolation B",
      slug: `messaging-cred-isolation-b-${TENANT_B}`,
    },
  ]);
  await db.insert(t).values([
    {
      tenantId: TENANT_A,
      provider: "nms",
      apiKeyCiphertext: CIPHERTEXT_A,
      senderNumber: "+10000000001",
      templates: {},
    },
    {
      tenantId: TENANT_B,
      provider: "nms",
      apiKeyCiphertext: CIPHERTEXT_B,
      senderNumber: "+10000000002",
      templates: {},
    },
  ]);
});

afterAll(async () => {
  await db.delete(t).where(inArray(t.tenantId, [TENANT_A, TENANT_B]));
  await db.delete(tenants).where(inArray(tenants.id, [TENANT_A, TENANT_B]));
});

describe("tenant_messaging_credentials — RLS is forced", () => {
  it("has row level security enabled and forced", async () => {
    const [row] = await db.execute<{ enabled: boolean; forced: boolean }>(sql`
      SELECT relrowsecurity AS enabled, relforcerowsecurity AS forced
      FROM pg_class WHERE relname = 'tenant_messaging_credentials'`);
    expect(row).toEqual({ enabled: true, forced: true });
  });
});

describe("tenant_messaging_credentials — cross-tenant READ isolation", () => {
  it("Tenant A cannot read Tenant B's row", async () => {
    const rows = await withTenantContext(TENANT_A, (tx) =>
      tx
        .select({ tenantId: t.tenantId, senderNumber: t.senderNumber })
        .from(t)
        .where(eq(t.tenantId, TENANT_B)),
    );
    expect(rows).toHaveLength(0);
  });

  it("Tenant A reads its own row (without the ciphertext)", async () => {
    const rows = await withTenantContext(TENANT_A, (tx) =>
      tx
        .select({ senderNumber: t.senderNumber })
        .from(t)
        .where(eq(t.tenantId, TENANT_A)),
    );
    expect(rows).toEqual([{ senderNumber: "+10000000001" }]);
  });

  it("app_user cannot read api_key_ciphertext, even for its own tenant", async () => {
    await expect(
      withTenantContext(TENANT_A, (tx) =>
        tx
          .select({ ciphertext: t.apiKeyCiphertext })
          .from(t)
          .where(eq(t.tenantId, TENANT_A)),
      ),
    ).rejects.toMatchObject({ cause: { code: PERMISSION_DENIED } });
  });

  it("messaging_credential_reader reads its own tenant's ciphertext only", async () => {
    const own = await withMessagingCredentialReadContext(TENANT_A, (tx) =>
      tx
        .select({ ciphertext: t.apiKeyCiphertext })
        .from(t)
        .where(eq(t.tenantId, TENANT_A)),
    );
    expect(own).toEqual([{ ciphertext: CIPHERTEXT_A }]);

    const other = await withMessagingCredentialReadContext(TENANT_A, (tx) =>
      tx
        .select({ ciphertext: t.apiKeyCiphertext })
        .from(t)
        .where(eq(t.tenantId, TENANT_B)),
    );
    expect(other).toHaveLength(0);
  });

  it("messaging_credential_reader cannot read columns outside its grant", async () => {
    await expect(
      withMessagingCredentialReadContext(TENANT_A, (tx) =>
        tx
          .select({ updatedBy: t.updatedBy })
          .from(t)
          .where(eq(t.tenantId, TENANT_A)),
      ),
    ).rejects.toMatchObject({ cause: { code: PERMISSION_DENIED } });
  });

  it("messaging_credential_reader cannot write", async () => {
    await expect(
      withMessagingCredentialReadContext(TENANT_A, (tx) =>
        tx
          .update(t)
          .set({ senderNumber: "+10000000009" })
          .where(eq(t.tenantId, TENANT_A)),
      ),
    ).rejects.toMatchObject({ cause: { code: PERMISSION_DENIED } });
  });
});

describe("tenant_messaging_credentials — cross-tenant WRITE isolation", () => {
  it("Tenant A cannot insert a row tagged with Tenant B", async () => {
    await db.delete(t).where(eq(t.tenantId, TENANT_B));
    try {
      await expect(
        withTenantContext(TENANT_A, (tx) =>
          tx.insert(t).values({
            tenantId: TENANT_B,
            provider: "nms",
            apiKeyCiphertext: CIPHERTEXT_A,
            senderNumber: "+10000000003",
            templates: {},
          }),
        ),
      ).rejects.toBeTruthy();
    } finally {
      await db.insert(t).values({
        tenantId: TENANT_B,
        provider: "nms",
        apiKeyCiphertext: CIPHERTEXT_B,
        senderNumber: "+10000000002",
        templates: {},
      });
    }
  });

  it("Tenant A cannot update Tenant B's row", async () => {
    await withTenantContext(TENANT_A, (tx) =>
      tx
        .update(t)
        .set({ senderNumber: "+10000000004", apiKeyCiphertext: CIPHERTEXT_A })
        .where(eq(t.tenantId, TENANT_B)),
    );
    expect(await senderOf(TENANT_B)).toEqual([
      { senderNumber: "+10000000002" },
    ]);
  });

  it("Tenant A cannot delete Tenant B's row", async () => {
    await withTenantContext(TENANT_A, (tx) =>
      tx.delete(t).where(eq(t.tenantId, TENANT_B)),
    );
    expect(await senderOf(TENANT_B)).toHaveLength(1);
  });

  it("app_user cannot move a row to another tenant (tenant_id is not updatable)", async () => {
    await expect(
      withTenantContext(TENANT_A, (tx) =>
        tx
          .update(t)
          .set({ tenantId: TENANT_B })
          .where(eq(t.tenantId, TENANT_A)),
      ),
    ).rejects.toMatchObject({ cause: { code: PERMISSION_DENIED } });
  });
});
