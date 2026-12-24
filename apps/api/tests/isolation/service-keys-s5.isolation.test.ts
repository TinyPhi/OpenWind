/**
 * Real-Postgres S1/S5/S8 isolation tests for in-tenant service keys (#1473 PR 2 / #1508):
 *   - service creates a ticket and reads it back, before and after key rotation
 *   - same service gets 404 for a ticket it did not create
 *   - service in Tenant A gets 404 for Tenant B's ticket
 *   - retried create with the same Idempotency-Key does not duplicate
 *   - service key carrying X-Acting-Person-Token is refused with 401
 *   - partner key without X-Acting-Person-Token is refused with 401
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  db,
  tenants,
  apiKeys,
  registeredServices,
  workflows,
  workflowStates,
  entityInstances,
  withTenantContext,
} from "@platform/db";
import {
  hashApiKey,
  requireActingPerson,
  type AuthContext,
} from "@platform/auth";
import { createEntity, createEntityType } from "@platform/entity-engine";
import { hasEntityAccess } from "../../src/lib/entity-access.js";
import { withIdempotency } from "../../src/lib/idempotency.js";

const TENANT_A = "aaaaaaaa-1473-4500-a000-000000000001";
const TENANT_B = "bbbbbbbb-1473-4500-b000-000000000002";
const SERVICE_KEY_RAW = "sk_live_service_s5_test_key_1";
const SERVICE_KEY_ROTATED_RAW = "sk_live_service_s5_test_key_2";
const PARTNER_KEY_RAW = "sk_live_partner_s5_test_key_1";

let serviceAId = "";
let serviceKeyAId = "";
let serviceKeyARotatedId = "";
let partnerKeyAId = "";
let entityTypeAId = "";
let workflowAId = "";
let ticketOwnedByServiceA = "";
let ticketOwnedByOtherUser = "";
let ticketInTenantB = "";

beforeAll(async () => {
  await db.insert(tenants).values([
    {
      id: TENANT_A,
      name: "Service Keys S5 A",
      slug: `service-keys-s5-a-${TENANT_A}`,
    },
    {
      id: TENANT_B,
      name: "Service Keys S5 B",
      slug: `service-keys-s5-b-${TENANT_B}`,
    },
  ]);

  const [svc] = await db
    .insert(registeredServices)
    .values({
      tenantId: TENANT_A,
      name: "S5 Service A",
      sourceSlug: "s5-service-a",
      contactEmail: "ops-s5@example.com",
      status: "active",
    })
    .returning({ id: registeredServices.id });
  serviceAId = svc?.id ?? "";

  const [k1] = await db
    .insert(apiKeys)
    .values({
      tenantId: TENANT_A,
      name: "s5-svc-key-1",
      keyHash: hashApiKey(SERVICE_KEY_RAW),
      scopes: ["entity:ticket:create", "entity:ticket:read"],
      scopesFormat: "action",
      keyKind: "service",
      serviceId: serviceAId,
    })
    .returning({ id: apiKeys.id });
  serviceKeyAId = k1?.id ?? "";

  const [k2] = await db
    .insert(apiKeys)
    .values({
      tenantId: TENANT_A,
      name: "s5-svc-key-2",
      keyHash: hashApiKey(SERVICE_KEY_ROTATED_RAW),
      scopes: ["entity:ticket:create", "entity:ticket:read"],
      scopesFormat: "action",
      keyKind: "service",
      serviceId: serviceAId,
      rotatedFrom: serviceKeyAId,
    })
    .returning({ id: apiKeys.id });
  serviceKeyARotatedId = k2?.id ?? "";

  const [pk] = await db
    .insert(apiKeys)
    .values({
      tenantId: TENANT_A,
      name: "s5-partner-key",
      keyHash: hashApiKey(PARTNER_KEY_RAW),
      scopes: ["entity:ticket:read"],
      scopesFormat: "action",
      keyKind: "partner",
      oidcClientId: `s5-partner-client-${TENANT_A}`,
      applicationName: "S5 Partner App",
      applicationContactEmail: "partner-s5@example.com",
    })
    .returning({ id: apiKeys.id });
  partnerKeyAId = pk?.id ?? "";

  await withTenantContext(TENANT_A, async (tx) => {
    const et = await createEntityType(tx, TENANT_A, {
      name: `s5_ticket_${Date.now()}`,
      plural: "s5_tickets",
      allowCustomFields: true,
    });
    entityTypeAId = et.id;
    const [wf] = await tx
      .insert(workflows)
      .values({
        tenantId: TENANT_A,
        entityTypeId: entityTypeAId,
        name: "S5 Workflow A",
        initialState: "open",
      })
      .returning({ id: workflows.id });
    workflowAId = wf?.id ?? "";
    await tx.insert(workflowStates).values({
      tenantId: TENANT_A,
      workflowId: workflowAId,
      name: "open",
      label: "Open",
      isTerminal: false,
      sortOrder: 0,
    });

    const owned = await createEntity(tx, TENANT_A, {
      entityTypeId: entityTypeAId,
      workflowId: workflowAId,
      fields: { title: "Owned by service" },
      assignedTo: "u-assignee",
      dueDate: new Date(Date.now() + 86_400_000).toISOString(),
      remark: "Created by service",
      createdBy: `service:${serviceAId}`,
      actorId: serviceKeyAId,
      actorType: "api_key",
      actingPersonId: `service:${serviceAId}`,
      severity: "medium",
    });
    ticketOwnedByServiceA = owned.id;

    const other = await createEntity(tx, TENANT_A, {
      entityTypeId: entityTypeAId,
      workflowId: workflowAId,
      fields: { title: "Owned by someone else" },
      assignedTo: "u-assignee",
      dueDate: new Date(Date.now() + 86_400_000).toISOString(),
      remark: "Created by human",
      createdBy: "u-human-other",
      severity: "medium",
    });
    ticketOwnedByOtherUser = other.id;
  });

  await withTenantContext(TENANT_B, async (tx) => {
    const et = await createEntityType(tx, TENANT_B, {
      name: `s5_ticket_b_${Date.now()}`,
      plural: "s5_tickets_b",
      allowCustomFields: true,
    });
    const [wf] = await tx
      .insert(workflows)
      .values({
        tenantId: TENANT_B,
        entityTypeId: et.id,
        name: "S5 Workflow B",
        initialState: "open",
      })
      .returning({ id: workflows.id });
    const other = await createEntity(tx, TENANT_B, {
      entityTypeId: et.id,
      workflowId: wf?.id,
      fields: { title: "Tenant B ticket" },
      assignedTo: "u-b",
      dueDate: new Date(Date.now() + 86_400_000).toISOString(),
      remark: "Tenant B",
      createdBy: `service:${serviceAId}`,
      severity: "medium",
    });
    ticketInTenantB = other.id;
  });
});

afterAll(async () => {
  for (const table of [
    "idempotency_keys",
    "workflow_events",
    "outbox_events",
    "entity_instances",
    "workflow_states",
    "workflows",
    "entity_fields",
    "entity_types",
    "api_keys",
    "registered_services",
  ]) {
    await db.execute(
      sql`DELETE FROM ${sql.identifier(table)} WHERE tenant_id IN (${TENANT_A}, ${TENANT_B})`,
    );
  }
  await db.delete(tenants).where(inArray(tenants.id, [TENANT_A, TENANT_B]));
});

function makeDualIdentityApp(auth: AuthContext) {
  const app = new Hono<{ Variables: { auth: AuthContext } }>();
  app.use(
    "*",
    async (c: Context<{ Variables: { auth: AuthContext } }>, next: Next) => {
      c.set("auth", auth);
      await next();
    },
  );
  app.get("/check", requireActingPerson(), (c) =>
    c.json({ actingPerson: c.get("actingPerson") }),
  );
  return app;
}

describe("service keys S1 / S5 isolation (#1473 PR 2 / #1508)", () => {
  it("allows the service to read a ticket it created, both before and after rotation", async () => {
    const actor = `service:${serviceAId}`;
    const [inst] = await withTenantContext(TENANT_A, (tx) =>
      tx
        .select()
        .from(entityInstances)
        .where(
          and(
            eq(entityInstances.id, ticketOwnedByServiceA),
            eq(entityInstances.tenantId, TENANT_A),
          ),
        ),
    );
    expect(inst).toBeDefined();
    if (!inst) return;
    const canRead = await withTenantContext(TENANT_A, (tx) =>
      hasEntityAccess(tx, TENANT_A, inst, actor, []),
    );
    expect(canRead).toBe(true);

    // Both original and rotated keys resolve to the exact same service:<id> identity
    const app1 = makeDualIdentityApp({
      tenantId: TENANT_A,
      userId: `apikey:${serviceKeyAId}`,
      roles: ["entity:ticket:read"],
    } as AuthContext);
    const app2 = makeDualIdentityApp({
      tenantId: TENANT_A,
      userId: `apikey:${serviceKeyARotatedId}`,
      roles: ["entity:ticket:read"],
    } as AuthContext);
    const r1 = await app1.request("/check");
    const r2 = await app2.request("/check");
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    const j1 = (await r1.json()) as { actingPerson: { userId: string } };
    const j2 = (await r2.json()) as { actingPerson: { userId: string } };
    expect(j1.actingPerson.userId).toBe(actor);
    expect(j2.actingPerson.userId).toBe(actor);
  });

  it("denies the service access to a ticket it did not create", async () => {
    const [inst] = await withTenantContext(TENANT_A, (tx) =>
      tx
        .select()
        .from(entityInstances)
        .where(eq(entityInstances.id, ticketOwnedByOtherUser)),
    );
    expect(inst).toBeDefined();
    if (!inst) return;
    const allowed = await withTenantContext(TENANT_A, (tx) =>
      hasEntityAccess(tx, TENANT_A, inst, `service:${serviceAId}`, []),
    );
    expect(allowed).toBe(false);
  });

  it("hides Tenant B's ticket from Tenant A's service context (RLS)", async () => {
    const rows = await withTenantContext(TENANT_A, (tx) =>
      tx
        .select({ id: entityInstances.id })
        .from(entityInstances)
        .where(eq(entityInstances.id, ticketInTenantB)),
    );
    expect(rows).toHaveLength(0);
  });

  it("refuses a service key carrying X-Acting-Person-Token (401, S1)", async () => {
    const app = makeDualIdentityApp({
      tenantId: TENANT_A,
      userId: `apikey:${serviceKeyAId}`,
      roles: ["entity:ticket:read"],
    } as AuthContext);
    const res = await app.request("/check", {
      headers: { "X-Acting-Person-Token": "unexpected-token" },
    });
    expect(res.status).toBe(401);
  });

  it("refuses a partner key without X-Acting-Person-Token (401, S1)", async () => {
    const app = makeDualIdentityApp({
      tenantId: TENANT_A,
      userId: `apikey:${partnerKeyAId}`,
      roles: ["entity:ticket:read"],
    } as AuthContext);
    const res = await app.request("/check");
    expect(res.status).toBe(401);
  });

  it("retried create with the same Idempotency-Key returns the cached response and creates only one ticket (S8)", async () => {
    const actor = `service:${serviceAId}`;
    const idempotencyKey = `s8-retry-${Date.now()}`;
    const payload = {
      workflowId: workflowAId,
      title: "Idempotent service ticket",
    };
    let handlerCalls = 0;
    const execute = () =>
      withIdempotency(
        {
          tenantId: TENANT_A,
          applicationActorId: serviceKeyAId,
          actingPersonId: actor,
          idempotencyKey,
        },
        payload,
        async () => {
          handlerCalls += 1;
          const created = await withTenantContext(TENANT_A, (tx) =>
            createEntity(tx, TENANT_A, {
              entityTypeId: entityTypeAId,
              workflowId: workflowAId,
              fields: { title: "Idempotent service ticket" },
              assignedTo: "u-assignee",
              dueDate: new Date(Date.now() + 86_400_000).toISOString(),
              remark: "Created via idempotency test",
              createdBy: actor,
              actorId: serviceKeyAId,
              actorType: "api_key",
              actingPersonId: actor,
              severity: "medium",
            }),
          );
          return { status: 201 as const, body: { data: { id: created.id } } };
        },
      );

    const first = await execute();
    const second = await execute();
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(handlerCalls).toBe(1);
    expect(second.body).toEqual(first.body);

    const createdId = (first.body as { data: { id: string } }).data.id;
    const rows = await withTenantContext(TENANT_A, (tx) =>
      tx
        .select({ id: entityInstances.id })
        .from(entityInstances)
        .where(
          and(
            eq(entityInstances.tenantId, TENANT_A),
            eq(entityInstances.id, createdId),
          ),
        ),
    );
    expect(rows).toHaveLength(1);
  });
});
