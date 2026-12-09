/**
 * ADR-025 Decision 5: the tenant purge keeps the `tenants` row as a tombstone
 * (status = 'purged'), so it must strip the WhatsApp consent and summary keys
 * from tenants.config -- they hold people's phone numbers -- as it clears the
 * logo. Other config keys stay. The tombstone write runs as
 * tenant_lifecycle_role, which needs UPDATE (config) from migration 0178.
 *
 * Real Postgres, as tenant-purge.isolation.test.ts; only BullMQ (an external
 * queue) is mocked, so the processor can be invoked with a synthetic job.
 */

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db, tenants } from "@platform/db";

let capturedProcessor: ((job: unknown) => Promise<void>) | null = null;

// vitest 4.x: mockImplementation must use a regular function (not arrow) when
// the mock is used with `new` -- arrow functions are not constructable.
vi.mock("bullmq", () => ({
  Queue: vi.fn(),
  Worker: vi.fn().mockImplementation(function (
    _queue: string,
    processor: (job: unknown) => Promise<void>,
  ) {
    capturedProcessor = processor;
    return { on: vi.fn(), close: vi.fn() };
  }),
}));

vi.mock("../../src/queues.js", () => ({ connection: {} }));

const TENANT_ID = "ffffffff-a000-4000-a000-000000000250";
const PHONE = "+15550100250";

beforeAll(async () => {
  await db.delete(tenants).where(eq(tenants.id, TENANT_ID));
  await db.insert(tenants).values({
    id: TENANT_ID,
    name: "ADR-025 purge tombstone tenant",
    slug: `adr-025-purge-tombstone-${Date.now()}`,
    status: "deleted",
    config: {
      whatsapp_enabled: true,
      whatsapp_ticket_name: false,
      whatsapp_consent: {
        "u-1": {
          enabled: true,
          phone: PHONE,
          updatedAt: "2026-12-01T10:00:00.000Z",
          policyVersion: "2",
        },
      },
      whatsapp_summary: { "u-1": { frequency: "daily", time: "09:00" } },
    },
  });

  // Import after mocks + fixtures so the captured processor is ready to run.
  await import("../../src/tenant-purge.js");
});

afterAll(async () => {
  await db.delete(tenants).where(eq(tenants.id, TENANT_ID));
});

describe("tenant-purge: WhatsApp keys on the tombstone (ADR-025 Decision 5)", () => {
  it("strips whatsapp_consent and whatsapp_summary from the purged tombstone's config", async () => {
    expect(capturedProcessor).not.toBeNull();

    await capturedProcessor!({
      id: "adr-025-purge-tombstone-job",
      attemptsMade: 1,
      opts: { attempts: 3 },
      data: { tenantId: TENANT_ID },
    });

    const [row] = await db
      .select({ status: tenants.status, config: tenants.config })
      .from(tenants)
      .where(eq(tenants.id, TENANT_ID))
      .limit(1);
    expect(row?.status).toBe("purged");
    const config = (row?.config ?? {}) as Record<string, unknown>;
    expect(config).not.toHaveProperty("whatsapp_consent");
    expect(config).not.toHaveProperty("whatsapp_summary");
    expect(JSON.stringify(config)).not.toContain(PHONE);
    // Organisation settings that hold no personal data stay.
    expect(config).toMatchObject({
      whatsapp_enabled: true,
      whatsapp_ticket_name: false,
    });
  });
});
