/**
 * Real-Postgres isolation & invariant tests for transition outcomes (#1592) and
 * the T20 remainder (#1607, integration contract R17).
 *
 * Run in CI or WSL2: pnpm test:isolation
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import {
  db,
  withTenantContext,
  tenants,
  entityTypes,
  workflows,
  workflowStates,
  workflowTransitions,
  workflowEvents,
  entityInstances,
  outboxEvents,
} from "@platform/db";
import {
  addWorkflowTransition,
  updateWorkflowTransition,
  listServicePermittedTransitions,
  classifyStateChangeByTransitions,
  isTransitionOutcome,
} from "@platform/workflow-engine";
import { createEntity, bulkSetState } from "@platform/entity-engine";

describe("transition outcomes & service-permitted isolation (#1592 / #1607)", () => {
  let tenantA = "";
  let tenantB = "";
  let wfA = "";
  let wfB = "";
  const adminCaller = { userId: "admin-a", isGlobalAdmin: true };
  const adminCallerB = { userId: "admin-b", isGlobalAdmin: true };

  beforeAll(async () => {
    const [a] = await db
      .insert(tenants)
      .values({ name: "OutIsoA", slug: `out-iso-a-${Date.now()}` })
      .returning({ id: tenants.id });
    const [b] = await db
      .insert(tenants)
      .values({ name: "OutIsoB", slug: `out-iso-b-${Date.now()}` })
      .returning({ id: tenants.id });
    tenantA = a!.id;
    tenantB = b!.id;

    const setup = async (tid: string, suffix: string): Promise<string> =>
      withTenantContext(tid, async (tx) => {
        const [et] = await tx
          .insert(entityTypes)
          .values({
            tenantId: tid,
            name: `out_et_${suffix}_${Date.now()}`,
            plural: "items",
          })
          .returning({ id: entityTypes.id });
        const [wf] = await tx
          .insert(workflows)
          .values({
            tenantId: tid,
            entityTypeId: et!.id,
            name: `WF ${suffix}`,
            initialState: "open",
            createdBy: `admin-${suffix}`,
          })
          .returning({ id: workflows.id });
        await tx.insert(workflowStates).values([
          { tenantId: tid, workflowId: wf!.id, name: "open", label: "Open" },
          {
            tenantId: tid,
            workflowId: wf!.id,
            name: "review",
            label: "Review",
          },
          {
            tenantId: tid,
            workflowId: wf!.id,
            name: "closed",
            label: "Closed",
            isTerminal: true,
          },
        ]);
        return wf!.id;
      });

    wfA = await setup(tenantA, "a");
    wfB = await setup(tenantB, "b");
  });

  afterAll(async () => {
    for (const tid of [tenantA, tenantB]) {
      if (!tid) continue;
      // workflow_events is append-only for app_user (ADR-001 Amendment 1), so cleanup uses the
      // owner connection directly rather than withTenantContext.
      await db.delete(workflowEvents).where(eq(workflowEvents.tenantId, tid));
      await withTenantContext(tid, async (tx) => {
        await tx.delete(outboxEvents).where(eq(outboxEvents.tenantId, tid));
        await tx
          .delete(entityInstances)
          .where(eq(entityInstances.tenantId, tid));
        await tx
          .delete(workflowTransitions)
          .where(eq(workflowTransitions.tenantId, tid));
        await tx.delete(workflowStates).where(eq(workflowStates.tenantId, tid));
        await tx.delete(workflows).where(eq(workflows.tenantId, tid));
        await tx.delete(entityTypes).where(eq(entityTypes.tenantId, tid));
      });
      await db.delete(tenants).where(eq(tenants.id, tid));
    }
  });

  it("refuses unknown outcome values at the DB CHECK constraint", async () => {
    await expect(
      withTenantContext(tenantA, (tx) =>
        tx.execute(
          sql`INSERT INTO workflow_transitions (tenant_id, workflow_id, from_state, to_state, outcome)
              VALUES (${tenantA}::uuid, ${wfA}::uuid, 'open', 'review', 'bogus')`,
        ),
      ),
    ).rejects.toThrow();
  });

  it("refuses combined deciding + servicePermitted, auto-clears existing flag, and isolates tenant list", async () => {
    // Combined save -> 422 SERVICE_PERMITTED_DECIDING
    await expect(
      withTenantContext(tenantA, (tx) =>
        addWorkflowTransition(tx, tenantA, wfA, adminCaller, {
          fromState: "open",
          toState: "review",
          outcome: "approved",
          servicePermitted: true,
        }),
      ),
    ).rejects.toMatchObject({ code: "SERVICE_PERMITTED_DECIDING" });

    // Terminal even when labelled completed -> 422 SERVICE_PERMITTED_TERMINAL (Q-7)
    await expect(
      withTenantContext(tenantA, (tx) =>
        addWorkflowTransition(tx, tenantA, wfA, adminCaller, {
          fromState: "review",
          toState: "closed",
          outcome: "completed",
          servicePermitted: true,
        }),
      ),
    ).rejects.toMatchObject({ code: "SERVICE_PERMITTED_TERMINAL" });

    // Flagged non-terminal transition in tenant A, then deciding outcome clears it
    const trA = await withTenantContext(tenantA, (tx) =>
      addWorkflowTransition(tx, tenantA, wfA, adminCaller, {
        fromState: "open",
        toState: "review",
        servicePermitted: true,
      }),
    );
    const updated = await withTenantContext(tenantA, (tx) =>
      updateWorkflowTransition(tx, tenantA, wfA, trA.id, adminCaller, {
        outcome: "approved",
      }),
    );
    expect(updated.servicePermitted).toBe(false);
    expect(updated.deciding).toBe(true);
    expect(updated.servicePermittedClearedBy).toBe(adminCaller.userId);
    expect(updated.servicePermittedClearedAt).toBeInstanceOf(Date);

    // Tenant B has its own flagged transition; tenant A never sees it
    const trB = await withTenantContext(tenantB, (tx) =>
      addWorkflowTransition(tx, tenantB, wfB, adminCallerB, {
        fromState: "open",
        toState: "review",
        servicePermitted: true,
      }),
    );

    const listA = await withTenantContext(tenantA, (tx) =>
      listServicePermittedTransitions(tx, tenantA),
    );
    expect(listA.map((x) => x.id)).toEqual([trA.id]);
    expect(listA.some((x) => x.id === trB.id)).toBe(false);
  });

  it("classes bulk state changes by workflow transitions (R5) and isolates tenant events", async () => {
    const instA = await withTenantContext(tenantA, async (tx) => {
      const [et] = await tx
        .select({ id: entityTypes.id })
        .from(entityTypes)
        .where(eq(entityTypes.tenantId, tenantA))
        .limit(1);
      return createEntity(tx, tenantA, {
        entityTypeId: et!.id,
        workflowId: wfA,
        fields: {},
        createdBy: adminCaller.userId,
      });
    });

    const classifier = (
      transitions: ReadonlyArray<{ outcome: string | null | undefined }>,
      targetIsTerminal: boolean,
    ) =>
      classifyStateChangeByTransitions(
        transitions.map((t) => ({
          outcome:
            t.outcome && isTransitionOutcome(t.outcome) ? t.outcome : null,
        })),
        targetIsTerminal,
      );

    // Tenant B cannot bulk-set tenant A's entity
    const crossTenantRes = await withTenantContext(tenantB, (tx) =>
      bulkSetState(
        tx,
        tenantB,
        [{ id: instA.id, state: "review" }],
        adminCallerB.userId,
        classifier,
      ),
    );
    expect(crossTenantRes.updatedIds).toEqual([]);
    expect(crossTenantRes.errors[0]?.code).toBe("ENTITY_NOT_FOUND");

    // Tenant A bulk-sets open -> review where trA (outcome: approved) joins them
    const resA = await withTenantContext(tenantA, (tx) =>
      bulkSetState(
        tx,
        tenantA,
        [{ id: instA.id, state: "review" }],
        adminCaller.userId,
        classifier,
      ),
    );
    expect(resA.updatedIds).toEqual([instA.id]);

    const eventsA = await withTenantContext(tenantA, (tx) =>
      tx
        .select({
          fromState: workflowEvents.fromState,
          toState: workflowEvents.toState,
          metadata: workflowEvents.metadata,
        })
        .from(workflowEvents)
        .where(
          and(
            eq(workflowEvents.instanceId, instA.id),
            eq(workflowEvents.tenantId, tenantA),
          ),
        ),
    );
    expect(eventsA).toContainEqual(
      expect.objectContaining({
        fromState: "open",
        toState: "review",
        metadata: expect.objectContaining({
          type: "direct-set",
          outcome: "approved",
          deciding: true,
        }),
      }),
    );

    const outboxA = await withTenantContext(tenantA, (tx) =>
      tx
        .select({
          eventType: outboxEvents.eventType,
          payload: outboxEvents.payload,
        })
        .from(outboxEvents)
        .where(eq(outboxEvents.tenantId, tenantA)),
    );
    expect(outboxA).toContainEqual({
      eventType: "workflow.transitioned",
      payload: expect.objectContaining({
        instanceId: instA.id,
        outcome: "approved",
      }),
    });
  });
});
