/**
 * #1473 test list: "a service's rows survive an erasure sweep untouched".
 *
 * A service is not a person, so erasing a person must leave everything the
 * service did as it was. Erasing the administrator who registered the service
 * and minted its key removes only that person's link (registered_services
 * created_by, api_keys created_by), never the service's own rows. Runs the
 * real eraseUserFromTenant in the route's context (withTenantContext).
 *
 * G-1: a service whose contact_email is the erased person's own address has
 * it redacted and is returned for the route to audit; a role mailbox stays.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq, sql } from "drizzle-orm";
import {
  db,
  tenants,
  tenantUsers,
  adminAuditLog,
  apiKeys,
  registeredServices,
  entityTypes,
  entityInstances,
  workflows,
  workflowEvents,
  withTenantContext,
} from "@platform/db";
import { hashApiKey } from "@platform/auth";
import {
  eraseUserFromTenant,
  type UserErasureResult,
} from "../../src/services/user-erasure.js";

const TENANT = "dddddddd-1473-4000-d000-000000000004";
const SERVICE_ID = "dddddddd-1473-4000-d000-0000000000a1";
const KEY_ID = "dddddddd-1473-4000-d000-0000000000b1";
const MINTER = "u-1473-minter";
const SERVICE_ACTOR = `service:${SERVICE_ID}`;
const SERVICE_NAME = "AssetFlow maintenance";
const CONTACT = "assetflow-ops@example.com";
const PERSONAL_SERVICE_ID = "dddddddd-1473-4000-d000-0000000000a2";
const OTHER_TENANT = "dddddddd-1473-4000-d000-000000000005";
const OTHER_SERVICE_ID = "dddddddd-1473-4000-d000-0000000000a3";

let erased: UserErasureResult;

let ticketId: string;
let commentId: string;
let createdAuditId: string;
let commentAuditId: string;

beforeAll(async () => {
  await db.insert(tenants).values({
    id: TENANT,
    name: "#1473 service erasure",
    slug: `service-erasure-${TENANT}`,
  });
  await db.insert(tenantUsers).values({
    tenantId: TENANT,
    userId: MINTER,
    email: "minter@example.com",
    displayName: "Mina Minter",
  });
  await db.insert(registeredServices).values({
    id: SERVICE_ID,
    tenantId: TENANT,
    name: SERVICE_NAME,
    contactEmail: CONTACT,
    status: "active",
    createdBy: MINTER,
  });
  await db.insert(registeredServices).values({
    id: PERSONAL_SERVICE_ID,
    tenantId: TENANT,
    name: "Pump telemetry",
    // The minter's own address, in another case and with spaces.
    contactEmail: "  Minter@Example.COM ",
    status: "active",
    createdBy: MINTER,
  });
  // Another tenant's service with the same address is out of reach.
  await db.insert(tenants).values({
    id: OTHER_TENANT,
    name: "#1473 service erasure (other tenant)",
    slug: `service-erasure-${OTHER_TENANT}`,
  });
  await db.insert(registeredServices).values({
    id: OTHER_SERVICE_ID,
    tenantId: OTHER_TENANT,
    name: "Pump telemetry",
    contactEmail: "minter@example.com",
    status: "active",
  });
  await db.insert(apiKeys).values({
    id: KEY_ID,
    tenantId: TENANT,
    name: "AssetFlow service key",
    keyHash: hashApiKey(`sk_service_erasure_${TENANT}`),
    scopesFormat: "action",
    scopes: ["entity:ticket:create", "entity:ticket:read"],
    keyKind: "service",
    serviceId: SERVICE_ID,
    createdBy: MINTER,
  });

  const [et] = await db
    .insert(entityTypes)
    .values({
      tenantId: TENANT,
      name: "svc_erasure_ticket",
      plural: "svc_erasure_tickets",
    })
    .returning({ id: entityTypes.id });
  if (!et) throw new Error("seed: entity type");
  const [wf] = await db
    .insert(workflows)
    .values({
      tenantId: TENANT,
      entityTypeId: et.id,
      name: "Service erasure workflow",
      initialState: "open",
    })
    .returning({ id: workflows.id });
  if (!wf) throw new Error("seed: workflow");

  const [ticket] = await db
    .insert(entityInstances)
    .values({
      tenantId: TENANT,
      entityTypeId: et.id,
      workflowId: wf.id,
      currentState: "open",
      fields: { title: "Replace pump seal" },
      createdBy: SERVICE_ACTOR,
    })
    .returning({ id: entityInstances.id });
  if (!ticket) throw new Error("seed: ticket");
  ticketId = ticket.id;

  const [event] = await db
    .insert(workflowEvents)
    .values({
      tenantId: TENANT,
      instanceId: ticketId,
      workflowId: wf.id,
      fromState: "open",
      toState: "open",
      triggeredBy: "api",
      actorId: SERVICE_ACTOR,
      metadata: { type: "comment", text: "Seal replaced, photos attached." },
    })
    .returning({ id: workflowEvents.id });
  if (!event) throw new Error("seed: comment");
  commentId = event.id;

  const audit = await db
    .insert(adminAuditLog)
    .values([
      {
        tenantId: TENANT,
        actorId: SERVICE_ACTOR,
        actorType: "service",
        resourceType: "ticket",
        resourceId: ticketId,
        action: "created",
        metadata: { keyId: KEY_ID },
      },
      {
        tenantId: TENANT,
        actorId: SERVICE_ACTOR,
        actorType: "service",
        resourceType: "ticket",
        resourceId: ticketId,
        action: "updated",
        metadata: { keyId: KEY_ID },
      },
    ])
    .returning({ id: adminAuditLog.id });
  createdAuditId = audit[0]!.id;
  commentAuditId = audit[1]!.id;

  erased = await withTenantContext(TENANT, (tx) =>
    eraseUserFromTenant(tx, TENANT, MINTER),
  );
});

afterAll(async () => {
  // admin_audit_log is append-only for app_user; clean up on the owner
  // connection, child tables first.
  await db.delete(adminAuditLog).where(eq(adminAuditLog.tenantId, TENANT));
  await db.delete(workflowEvents).where(eq(workflowEvents.tenantId, TENANT));
  await db.delete(entityInstances).where(eq(entityInstances.tenantId, TENANT));
  await db.delete(workflows).where(eq(workflows.tenantId, TENANT));
  await db.delete(entityTypes).where(eq(entityTypes.tenantId, TENANT));
  await db.delete(apiKeys).where(eq(apiKeys.tenantId, TENANT));
  await db
    .delete(registeredServices)
    .where(eq(registeredServices.tenantId, TENANT));
  await db.delete(tenantUsers).where(eq(tenantUsers.tenantId, TENANT));
  await db
    .delete(registeredServices)
    .where(eq(registeredServices.tenantId, OTHER_TENANT));
  await db.execute(sql`DELETE FROM tenants WHERE id = ${TENANT}`);
  await db.execute(sql`DELETE FROM tenants WHERE id = ${OTHER_TENANT}`);
});

describe("user erasure leaves a service's rows untouched (#1473)", () => {
  it("keeps the registered service, dropping only the erased person's created_by", async () => {
    const [svc] = await db
      .select()
      .from(registeredServices)
      .where(eq(registeredServices.id, SERVICE_ID));
    expect(svc).toMatchObject({
      tenantId: TENANT,
      name: SERVICE_NAME,
      contactEmail: CONTACT,
      status: "active",
      createdBy: null,
    });
  });

  it("redacts a contact_email equal to the erased person's address and returns that service (G-1)", async () => {
    const [svc] = await db
      .select()
      .from(registeredServices)
      .where(eq(registeredServices.id, PERSONAL_SERVICE_ID));
    expect(svc).toMatchObject({
      contactEmail: "[REDACTED]",
      status: "active",
      createdBy: null,
    });
    expect(erased.redactedServiceContacts).toEqual([
      { id: PERSONAL_SERVICE_ID },
    ]);
  });

  it("leaves another tenant's service with the same contact_email untouched", async () => {
    const [svc] = await db
      .select({ contactEmail: registeredServices.contactEmail })
      .from(registeredServices)
      .where(eq(registeredServices.id, OTHER_SERVICE_ID));
    expect(svc?.contactEmail).toBe("minter@example.com");
  });

  it("keeps the service key bound to the same service", async () => {
    const [key] = await db.select().from(apiKeys).where(eq(apiKeys.id, KEY_ID));
    expect(key?.keyKind).toBe("service");
    expect(key?.serviceId).toBe(SERVICE_ID);
    expect(key?.revokedAt).toBeNull();
    // The erased person's link to the key is removed, as for any key (#688).
    expect(key?.createdBy).toBe("[REDACTED]");
  });

  it("keeps the ticket the service created, still attributed to the service", async () => {
    const [ticket] = await db
      .select({
        createdBy: entityInstances.createdBy,
        fields: entityInstances.fields,
      })
      .from(entityInstances)
      .where(eq(entityInstances.id, ticketId));
    expect(ticket?.createdBy).toBe(SERVICE_ACTOR);
    expect(ticket?.fields).toEqual({ title: "Replace pump seal" });
  });

  it("keeps the service's comment and its text", async () => {
    const [event] = await db
      .select({
        actorId: workflowEvents.actorId,
        metadata: workflowEvents.metadata,
      })
      .from(workflowEvents)
      .where(eq(workflowEvents.id, commentId));
    expect(event?.actorId).toBe(SERVICE_ACTOR);
    expect(event?.metadata).toEqual({
      type: "comment",
      text: "Seal replaced, photos attached.",
    });
  });

  it("keeps the service's audit rows as actor_type service with the service id", async () => {
    for (const id of [createdAuditId, commentAuditId]) {
      const [row] = await db
        .select({
          actorId: adminAuditLog.actorId,
          actorType: adminAuditLog.actorType,
          metadata: adminAuditLog.metadata,
        })
        .from(adminAuditLog)
        .where(eq(adminAuditLog.id, id));
      expect(row).toEqual({
        actorId: SERVICE_ACTOR,
        actorType: "service",
        metadata: { keyId: KEY_ID },
      });
    }
  });
});
