/**
 * ADR-025 Decision 5: user erasure removes the user's WhatsApp consent (with
 * the number they agreed to) and summary schedule from tenants.config, and
 * nothing else. Runs the real eraseUserFromTenant in the route's context
 * (withTenantContext) against real Postgres; another user's entries, other
 * config keys and another tenant with the same user id stay as they were.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { db, tenants, withTenantContext } from "@platform/db";
import {
  eraseUserFromTenant,
  type UserErasureResult,
} from "../../src/services/user-erasure.js";

const TENANT = "aaaaaaaa-0250-4000-a000-000000000051";
const BYSTANDER = "bbbbbbbb-0250-4000-b000-000000000052";
const TARGET = "u-whatsapp-erasure-target";
const OTHER = "u-whatsapp-erasure-other";
const TARGET_PHONE = "+15550100051";
const OTHER_PHONE = "+15550100052";

function config(): Record<string, unknown> {
  return {
    whatsapp_enabled: true,
    whatsapp_consent: {
      [TARGET]: {
        enabled: true,
        phone: TARGET_PHONE,
        updatedAt: "2026-12-01T10:00:00.000Z",
        policyVersion: "2",
      },
      [OTHER]: {
        enabled: true,
        phone: OTHER_PHONE,
        updatedAt: "2026-12-01T10:00:00.000Z",
        policyVersion: "2",
      },
    },
    whatsapp_summary: {
      [TARGET]: { frequency: "daily", time: "09:00" },
      [OTHER]: { frequency: "off" },
    },
    communication_policy: { version: "2", text: "Our rules." },
  };
}

async function readConfig(tenantId: string): Promise<Record<string, unknown>> {
  const [row] = await db
    .select({ config: tenants.config })
    .from(tenants)
    .where(eq(tenants.id, tenantId));
  return (row?.config ?? {}) as Record<string, unknown>;
}

async function cleanUp(): Promise<void> {
  await db.delete(tenants).where(inArray(tenants.id, [TENANT, BYSTANDER]));
}

let result: UserErasureResult;

beforeAll(async () => {
  await cleanUp();
  await db.insert(tenants).values([
    {
      id: TENANT,
      name: "WhatsApp erasure",
      slug: `whatsapp-erasure-${TENANT}`,
      config: config(),
    },
    {
      id: BYSTANDER,
      name: "WhatsApp erasure bystander",
      slug: `whatsapp-erasure-${BYSTANDER}`,
      config: config(),
    },
  ]);
  result = await withTenantContext(TENANT, (tx) =>
    eraseUserFromTenant(tx, TENANT, TARGET),
  );
});

afterAll(cleanUp);

describe("user erasure — WhatsApp entries in tenants.config (ADR-025 Decision 5)", () => {
  it("returns the number the user had agreed to, so the route can opt it out", () => {
    expect(result.whatsappPhone).toBe(TARGET_PHONE);
  });

  it("removes the user's consent and summary entries", async () => {
    const cfg = await readConfig(TENANT);
    const consent = cfg["whatsapp_consent"] as Record<string, unknown>;
    const summary = cfg["whatsapp_summary"] as Record<string, unknown>;
    expect(consent).not.toHaveProperty(TARGET);
    expect(summary).not.toHaveProperty(TARGET);
    expect(JSON.stringify(cfg)).not.toContain(TARGET_PHONE);
  });

  it("keeps another user's entries and the rest of config", async () => {
    const cfg = await readConfig(TENANT);
    expect(cfg["whatsapp_enabled"]).toBe(true);
    expect(cfg["whatsapp_consent"]).toHaveProperty(OTHER);
    expect(cfg["whatsapp_summary"]).toHaveProperty(OTHER);
    expect(cfg["communication_policy"]).toEqual({
      version: "2",
      text: "Our rules.",
    });
  });

  it("leaves another tenant with the same user id untouched", async () => {
    expect(await readConfig(BYSTANDER)).toEqual(config());
  });

  it("is safe to repeat: a second erasure finds no number", async () => {
    const again = await withTenantContext(TENANT, (tx) =>
      eraseUserFromTenant(tx, TENANT, TARGET),
    );
    expect(again.whatsappPhone).toBeNull();
  });
});
