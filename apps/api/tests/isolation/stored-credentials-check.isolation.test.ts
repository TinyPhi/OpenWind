/**
 * stored_credentials_exist() (migration 0204): the startup check of SECRETS_PROVIDER=none. It must
 * see every tenant although app_user cannot, and tell app_user nothing but yes or no. Everything
 * runs in a transaction that is rolled back, so other suites' rows are only hidden, never changed.
 */
import { describe, it, expect } from "vitest";
import { sql } from "drizzle-orm";
import { db, hasStoredCredentials } from "@platform/db";

const TENANT = "aaaaaaaa-1796-4000-a000-000000000001";
const CONNECTOR = "aaaaaaaa-1796-4000-a000-000000000002";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
class Rollback extends Error {}

/** Empties the tables, adds one tenant and connector, runs `work`, then undoes it all. */
async function inRolledBackTx(work: (tx: Tx) => Promise<void>): Promise<void> {
  await db
    .transaction(async (tx) => {
      await tx.execute(sql`DELETE FROM connector_credentials`);
      await tx.execute(sql`DELETE FROM tenant_messaging_credentials`);
      await tx.execute(sql`DELETE FROM event_subscriptions`);
      await tx.execute(
        sql`INSERT INTO tenants (id, name, slug) VALUES (${TENANT}, 'stored check', 'stored-check-1796')`,
      );
      await tx.execute(
        sql`INSERT INTO connector_definitions (id, slug, name, version, category, allowed_hosts) VALUES (${CONNECTOR}, 'stored-check-1796', 'stored check', '1.0.0', 'other', '{}')`,
      );
      await work(tx);
      throw new Rollback();
    })
    .catch((err: unknown) => {
      if (!(err instanceof Rollback)) throw err;
    });
}

/** Asked as app_user with no tenant set, as the API and worker do at startup. */
async function askAsAppUser(tx: Tx): Promise<unknown> {
  await tx.execute(sql`SET LOCAL ROLE app_user`);
  const [row] = await tx.execute<{ stored: boolean }>(
    sql`SELECT public.stored_credentials_exist() AS stored`,
  );
  await tx.execute(sql`RESET ROLE`);
  return row?.stored;
}

function addConnector(tx: Tx, secrets: Record<string, string>) {
  return tx.execute(
    sql`INSERT INTO connector_credentials (tenant_id, connector_id, secrets) VALUES (${TENANT}, ${CONNECTOR}, ${JSON.stringify(secrets)}::jsonb)`,
  );
}

describe("stored_credentials_exist (#1796)", () => {
  it("answers no without credentials, also for a connector that needs none", async () => {
    await inRolledBackTx(async (tx) => {
      expect(await askAsAppUser(tx)).toBe(false);
      await addConnector(tx, {});
      expect(await askAsAppUser(tx)).toBe(false);
    });
  });

  it("answers yes for one tenant's connector credential that app_user cannot see", async () => {
    await inRolledBackTx(async (tx) => {
      await addConnector(tx, { webhookSigningSecret: "vault:v1:x" });
      await tx.execute(sql`SET LOCAL ROLE app_user`);
      await tx.execute(
        sql`SELECT set_config('app.tenant_id', 'aaaaaaaa-1796-4000-a000-0000000000ff', true)`,
      );
      const visible = await tx.execute(
        sql`SELECT id FROM connector_credentials`,
      );
      expect(visible).toHaveLength(0);
      await tx.execute(sql`RESET ROLE`);
      expect(await askAsAppUser(tx)).toBe(true);
    });
  });

  it("answers yes for a disabled connector's credential", async () => {
    await inRolledBackTx(async (tx) => {
      await addConnector(tx, { token: "vault:v1:x" });
      await tx.execute(
        sql`UPDATE connector_credentials SET disabled_at = now()`,
      );
      expect(await askAsAppUser(tx)).toBe(true);
    });
  });

  it("answers yes for a WhatsApp provider key", async () => {
    await inRolledBackTx(async (tx) => {
      await tx.execute(
        sql`INSERT INTO tenant_messaging_credentials (tenant_id, provider, api_key_ciphertext, sender_number) VALUES (${TENANT}, 'nms', 'vault:v1:x', '+15550112690')`,
      );
      expect(await askAsAppUser(tx)).toBe(true);
    });
  });

  it("answers yes for an event subscription, also a disabled one", async () => {
    await inRolledBackTx(async (tx) => {
      await tx.execute(
        sql`INSERT INTO event_subscriptions (tenant_id, url, event_types, secret_ciphertext, status, created_by) VALUES (${TENANT}, 'https://example.com/hook', '{work_item.created}', 'vault:v1:x', 'disabled', 'user-1796')`,
      );
      expect(await askAsAppUser(tx)).toBe(true);
    });
  });

  it("raises an error, not no, when its owner is limited by row-level security", async () => {
    await inRolledBackTx(async (tx) => {
      await tx.execute(
        sql`CREATE ROLE stored_check_plain_1796 NOLOGIN NOBYPASSRLS`,
      );
      await tx.execute(
        sql`GRANT USAGE, CREATE ON SCHEMA public TO stored_check_plain_1796`,
      );
      await tx.execute(
        sql`ALTER FUNCTION public.stored_credentials_exist() OWNER TO stored_check_plain_1796`,
      );
      const err: unknown = await tx
        .transaction((sp) =>
          sp.execute(sql`SELECT public.stored_credentials_exist()`),
        )
        .catch((e: unknown) => e);
      expect(String((err as Error).cause ?? err)).toContain("BYPASSRLS");
    });
  });

  it("can be called by app_user but not by the reporting role", async () => {
    const [row] = await db.execute<{ app: boolean; analytics: boolean }>(
      sql`SELECT has_function_privilege('app_user', 'public.stored_credentials_exist()', 'EXECUTE') AS app,
                 has_function_privilege('analytics_user', 'public.stored_credentials_exist()', 'EXECUTE') AS analytics`,
    );
    expect(row).toEqual({ app: true, analytics: false });
  });

  it("reaches the startup check as a yes or no", async () => {
    expect(typeof (await hasStoredCredentials())).toBe("boolean");
  });
});
