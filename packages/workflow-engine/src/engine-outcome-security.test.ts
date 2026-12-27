import { describe, it, expect, vi } from "vitest";
import type { DbOrTx } from "@platform/db";

vi.mock("@platform/db", () => ({
  isOpenSourceRefViolation: () => false,
  entityInstances: { id: "id", tenantId: "tenantId", workflowId: "workflowId" },
  entityFields: {
    entityTypeId: "entityTypeId",
    tenantId: "tenantId",
    name: "name",
    sensitivity: "sensitivity",
  },
  workflows: { id: "id", tenantId: "tenantId" },
  workflowTransitions: {
    id: "id",
    workflowId: "workflowId",
    fromState: "fromState",
    tenantId: "tenantId",
  },
  workflowStates: {
    workflowId: "workflowId",
    tenantId: "tenantId",
    name: "name",
    isTerminal: "isTerminal",
  },
  workflowEvents: {
    tenantId: "tenantId",
    instanceId: "instanceId",
    idempotencyKey: "idempotencyKey",
  },
  outboxEvents: {
    tenantId: "tenantId",
    eventType: "eventType",
    deliveredAt: "deliveredAt",
  },
}));

vi.mock("@platform/entity-engine", () => ({
  lockStateForEntry: vi.fn(async () => true),
  loadFillContext: vi.fn(async () => ({
    types: new Map<string, string>(),
    labels: new Map<string, string>(),
    context: { entityId: "", skipAvScan: false, files: new Map() },
  })),
  fillStatus: vi.fn((_type: string, value: unknown) =>
    value === null || value === undefined || value === ""
      ? "missing"
      : "filled",
  ),
}));

vi.mock("@platform/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { executeTransition, getAvailableTransitions } from "./engine.js";

function makeSelectChain(rows: unknown[]) {
  const result = Promise.resolve(rows);
  return {
    from: () => ({
      where: () => ({
        limit: () => result,
        for: () => ({ limit: () => result }),
        then: result.then.bind(result),
        catch: result.catch.bind(result),
      }),
    }),
  };
}

describe("transition-outcomes security checks (abmish PR #1709 review)", () => {
  it("strips caller-supplied outcome and deciding keys from workflow_events.metadata on unlabelled transitions", async () => {
    const insertedEvents: Array<Record<string, unknown>> = [];
    const insertedOutbox: Array<Record<string, unknown>> = [];
    let selectCall = 0;

    const selectResults: unknown[][] = [
      // lockInstance
      [
        {
          id: "inst-1",
          tenantId: "t-1",
          entityTypeId: "et-1",
          workflowId: "wf-1",
          currentState: "open",
          fields: {},
          createdBy: "u-creator",
          assignedTo: null,
        },
      ],
      // workflow
      [{ id: "wf-1", tenantId: "t-1", isActive: true }],
      // transition (unlabelled: outcome = null)
      [
        {
          id: "tr-1",
          workflowId: "wf-1",
          fromState: "open",
          toState: "in_progress",
          allowedRoles: [],
          conditions: null,
          requiresComment: false,
          requiresFields: [],
          servicePermitted: false,
          outcome: null,
        },
      ],
      // entityFields sensitivity lookup (caller sent non-empty metadata)
      [],
      // cancelPendingSlaTimers
      [],
      // scheduleSlaIfNeeded
      [],
    ];

    const fakeDb = {
      select: () => makeSelectChain(selectResults[selectCall++] ?? []),
      update: () => ({
        set: () => ({
          where: () => Promise.resolve([]),
        }),
      }),
      insert: (table: unknown) => ({
        values: (val: Record<string, unknown>) => {
          const isWorkflowEvents =
            val["instanceId"] === "inst-1" && "triggeredBy" in val;
          if (isWorkflowEvents && !("eventType" in val)) {
            insertedEvents.push(val);
            return {
              returning: () =>
                Promise.resolve([
                  {
                    id: "ev-1",
                    instanceId: "inst-1",
                    workflowId: "wf-1",
                    fromState: "open",
                    toState: "in_progress",
                    triggeredBy: "user",
                    actorId: "u-1",
                    comment: null,
                    metadata: val["metadata"],
                    createdAt: new Date(),
                    originMechanism: null,
                    originOidcClientId: null,
                    originPerformerUserId: null,
                  },
                ]),
            };
          }
          insertedOutbox.push(val);
          void table;
          return Promise.resolve([]);
        },
      }),
    } as unknown as DbOrTx;

    const event = await executeTransition(fakeDb, "t-1", {
      instanceId: "inst-1",
      transitionId: "tr-1",
      actorId: "u-1",
      actorRoles: ["admin"],
      metadata: {
        outcome: "approved",
        deciding: true,
        note: "legit",
      },
    });

    expect(event.metadata).toEqual({ note: "legit" });
    expect("outcome" in (insertedEvents[0]?.["metadata"] as object)).toBe(
      false,
    );
    expect("deciding" in (insertedEvents[0]?.["metadata"] as object)).toBe(
      false,
    );
    expect(insertedOutbox[0]).toBeDefined();
    expect(
      "outcome" in
        ((insertedOutbox[0]?.["payload"] ?? {}) as Record<string, unknown>),
    ).toBe(false);
  });

  it("omits servicePermittedClearedBy and servicePermittedClearedAt from getAvailableTransitions", async () => {
    let selectCall = 0;
    const selectResults: unknown[][] = [
      // instance
      [
        {
          id: "inst-1",
          tenantId: "t-1",
          workflowId: "wf-1",
          currentState: "open",
          fields: {},
          createdBy: "u-creator",
          assignedTo: null,
        },
      ],
      // transitions
      [
        {
          id: "tr-1",
          workflowId: "wf-1",
          fromState: "open",
          toState: "review",
          label: "Approve stage",
          allowedRoles: [],
          conditions: null,
          requiresComment: false,
          requiresFields: [],
          servicePermitted: false,
          outcome: "approved",
          servicePermittedClearedAt: new Date("2026-12-27T00:00:00.000Z"),
          servicePermittedClearedBy: "secret-admin-user-id",
          sortOrder: 1,
        },
      ],
      // terminal states
      [],
    ];

    const fakeDb = {
      select: () => makeSelectChain(selectResults[selectCall++] ?? []),
    } as unknown as DbOrTx;

    const list = await getAvailableTransitions(
      fakeDb,
      "t-1",
      "inst-1",
      ["agent"],
      "u-agent",
    );

    expect(list).toHaveLength(1);
    expect(list[0]?.outcome).toBe("approved");
    expect(list[0]?.deciding).toBe(true);
    expect("servicePermittedClearedBy" in (list[0] ?? {})).toBe(false);
    expect("servicePermittedClearedAt" in (list[0] ?? {})).toBe(false);
  });
});
