import { describe, it, expect, vi, beforeEach } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";

const executed: { ctx: string; text: string; params: unknown[] }[] = [];
const dialect = new PgDialect();

const makeRunner = (ctx: string) =>
  vi.fn(
    async (
      _tenantId: string,
      fn: (tx: { execute: (q: SQL) => Promise<unknown[]> }) => Promise<unknown>,
    ) =>
      fn({
        execute: async (q: SQL) => {
          const { sql: text, params } = dialect.sqlToQuery(q);
          executed.push({ ctx, text, params });
          return [];
        },
      }),
  );

vi.mock("@platform/db", () => ({
  withTenantContext: makeRunner("tenant"),
  withEventLogMaintenanceContext: makeRunner("eventlog"),
}));
const mockEnv = {
  RETENTION_BATCH_SIZE: 100,
  RETENTION_BATCH_PAUSE_MS: 0,
  EVENT_SUBSCRIPTIONS_ENABLED: false,
};
vi.mock("@platform/config", () => ({
  env: mockEnv,
}));
vi.mock("@platform/telemetry", () => ({
  retentionDeletedRowsTotal: { add: vi.fn() },
}));
vi.mock("@platform/automation-engine", () => ({
  OUTBOUND_HANDOFF_EVENT: "notification.outbound_requested",
}));

const { sweepTenant } = await import("./retention-sweep.js");

const policy = {
  hold: false,
  noiseDays: 90,
  commentDays: 365,
  evidenceDays: 2555,
};
const TENANT = "11111111-1111-4111-8111-111111111111";

describe("sweepTenant extended tables", () => {
  beforeEach(() => {
    executed.length = 0;
  });

  it("deletes recipients before notifications, each filtered by tenant", async () => {
    await sweepTenant(TENANT, policy);
    const deletes = executed
      .map((e) => e.text.match(/^DELETE FROM (\w+)/)?.[1])
      .filter(Boolean);
    expect(deletes).toEqual([
      "workflow_events",
      "workflow_events",
      "workflow_events",
      "outbox_events",
      "tenant_usage_daily",
      "notification_recipients",
      "notifications",
      "connector_delivery_attempts",
      "event_subscription_attempts",
      "event_subscription_deliveries",
      "automation_executions",
      "dead_letter_events",
      "idempotency_keys",
      "unmatched_people",
    ]);
  });

  it("expires held event subscription deliveries older than 7 days", async () => {
    await sweepTenant(TENANT, policy);
    const expiryUpdate = executed.find((e) =>
      e.text.startsWith("UPDATE event_subscription_deliveries"),
    );
    expect(expiryUpdate).toBeDefined();
    expect(expiryUpdate?.text).toContain("status = CASE WHEN status = 'held'");
    expect(expiryUpdate?.params).toContain(TENANT);
  });

  it("scopes every new delete to the tenant and the noise window", async () => {
    await sweepTenant(TENANT, policy);
    const added = executed.filter((e) =>
      /^DELETE FROM (notification|connector|automation_executions|dead_letter|idempotency)/.test(
        e.text,
      ),
    );
    expect(added).toHaveLength(6);
    for (const e of added) {
      expect(e.ctx).toBe("tenant");
      expect(e.text).toMatch(/tenant_id = \$\d+/);
      expect(e.params).toContain(TENANT);
      expect(e.params).toContain(90);
    }
  });

  it("deletes an outbox row on one marker only for the types a single poller claims", async () => {
    await sweepTenant(TENANT, policy);
    const outbox = executed.find((e) =>
      e.text.startsWith("DELETE FROM outbox_events"),
    );
    // The query with its bound values written in, one space between words.
    const text = (outbox?.text ?? "")
      .replace(/\$(\d+)/g, (_m, n: string) =>
        String(outbox?.params[Number(n) - 1]),
      )
      .replace(/\s+/g, " ");

    expect(text).toContain(
      "(delivered_at IS NOT NULL AND notified_delivered_at IS NOT NULL)",
    );
    expect(text).toContain(
      "OR (delivered_at IS NOT NULL AND event_type IN (entity.created, notification.outbound_requested))",
    );
    expect(text).toContain(
      "OR (notified_delivered_at IS NOT NULL AND event_type IN (" +
        [
          "comment.mentioned",
          "comment.mention_access_granted",
          "comment.replied",
          "access.granted",
          "access.revoked",
          "access.updated",
          "system.error",
          "comment.created",
          "access_request.created",
          "access_request.updated",
          "ticket.severity_changed",
        ].join(", ") +
        "))",
    );
    // Both pollers claim it, so one marker is not enough; the others are read again later.
    for (const kept of [
      "workflow.transitioned",
      "entity.due_date_overdue",
      "entity.due_date_approaching",
      "workflow.sla_scheduled",
    ]) {
      expect(text).not.toContain(kept);
    }
  });

  it("does nothing for a held tenant", async () => {
    const result = await sweepTenant(TENANT, { ...policy, hold: true });
    expect(executed).toHaveLength(0);
    expect(Object.values(result).every((n) => n === 0)).toBe(true);
  });

  it("does not require subscriptions_fanned_out_at when EVENT_SUBSCRIPTIONS_ENABLED is false (M-1)", async () => {
    mockEnv.EVENT_SUBSCRIPTIONS_ENABLED = false;
    await sweepTenant(TENANT, policy);
    const outbox = executed.find((e) =>
      e.text.startsWith("DELETE FROM outbox_events"),
    );
    expect(outbox?.text).not.toContain("subscriptions_fanned_out_at");
  });

  it("requires subscriptions_fanned_out_at IS NOT NULL when EVENT_SUBSCRIPTIONS_ENABLED is true (M-1)", async () => {
    mockEnv.EVENT_SUBSCRIPTIONS_ENABLED = true;
    try {
      await sweepTenant(TENANT, policy);
      const outbox = executed.find((e) =>
        e.text.startsWith("DELETE FROM outbox_events"),
      );
      expect(outbox?.text).toContain("subscriptions_fanned_out_at IS NOT NULL");
    } finally {
      mockEnv.EVENT_SUBSCRIPTIONS_ENABLED = false;
    }
  });
});
