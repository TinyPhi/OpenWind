/**
 * Isolation tests for POST /api/v1/tickets (ADR-012 Phase B, PR B3,
 * spec R6/R8/R9/R11/R13/R14).
 *
 * Real Postgres connection, RLS + app_user enforced (not mocked). As in the
 * other third-party isolation suites, `actingPerson` is set directly via a
 * stub middleware — the thing under test here is this route's own
 * force-to-initial-state, scope, actor-identity, and payload-guard behavior.
 */

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import { eq, and, isNull } from "drizzle-orm";
import {
  db,
  tenants,
  workflows,
  workflowStates,
  adminAuditLog,
  apiKeys,
  entityInstances,
  workflowEvents,
  outboxEvents,
  withTenantContext,
} from "@platform/db";
import {
  createEntityType,
  registerEntityAuditHook,
} from "@platform/entity-engine";
import { writeAuditEntry } from "@platform/audit";
import { hashApiKey } from "@platform/auth";
import type { AuthContext, ActingPersonContext } from "@platform/auth";
import { createThirdPartyTicketHandler } from "../../src/routes/third-party/tickets.js";

// assignedTo now resolves against a real Zitadel org-users lookup (an
// external service call, not the database -- mocking it here follows
// testing-conventions.md's "mock at service boundaries, never the DB"
// rule). "some-assignee" resolves to itself so every existing assertion
// against that literal string keeps working.
import type * as ZitadelManagement from "../../src/lib/zitadel-management.js";
vi.mock("../../src/lib/zitadel-management.js", async (importOriginal) => {
  const real = await importOriginal<typeof ZitadelManagement>();
  return {
    ...real,
    listOrgUsers: async () => [
      {
        userId: "some-assignee",
        email: "some-assignee@example.com",
        displayName: "some-assignee",
        loginName: "some-assignee",
        phone: undefined,
      },
      // Distinct userId/loginName pair -- proves username resolution
      // actually maps to the canonical id, not just an identity function.
      {
        userId: "real-user-id-999",
        email: "bob@example.com",
        displayName: "Bob",
        loginName: "bob-username",
        phone: undefined,
      },
    ],
  };
});

const TENANT = "12121212-0000-4000-a000-000000000506";
const API_KEY_ID = "33333333-3333-3333-3333-333333333333";
const ORIGIN_OIDC_CLIENT_ID = "third-party-ticket-create-test-client";

let entityTypeId: string;
let workflowId: string;
const createdInstanceIds: string[] = [];

beforeAll(async () => {
  // This test builds a bare Hono app directly from the route handler and
  // never imports apps/api/src/app.ts, so app.ts's own module-load-time
  // registerEntityAuditHook call never runs — mirror that exact wiring here
  // so the "records actor_type/acting_person_id" test below can observe a
  // real audit row from the real creation flow, not a hand-inserted one.
  registerEntityAuditHook(async (p) => {
    await writeAuditEntry(p.db, {
      tenantId: p.tenantId,
      actorId: p.actorId,
      actorType: p.actorType,
      actingPersonId: p.actingPersonId,
      metadata: p.metadata,
      resourceType: p.resourceType,
      resourceId: p.resourceId,
      action: p.action,
      beforeSnapshot: p.beforeSnapshot,
      afterSnapshot: p.afterSnapshot,
      entityFields: p.entityFields,
    });
  });

  await db.insert(tenants).values({
    id: TENANT,
    name: "3P Ticket Create Tenant",
    slug: `3p-ticket-create-${TENANT}`,
  });

  // docs/specs/third-party-api-origin-tagging.md — the create route now
  // resolves the authenticating key's oidcClientId (resolveOriginOidcClientId)
  // via a real DB lookup, not just the stubbed auth context above. Matches
  // apiKeyAuth()'s synthetic "apikey:33333333-..." id so that lookup succeeds
  // the same way it would for a genuinely authenticated request.
  await db.insert(apiKeys).values({
    id: API_KEY_ID,
    tenantId: TENANT,
    name: "3P Ticket Create Test Key",
    keyHash: hashApiKey(`sk_3p_ticket_create_test_${TENANT}`),
    scopesFormat: "action",
    scopes: ["entity:ticket:create"],
    oidcClientId: ORIGIN_OIDC_CLIENT_ID,
  });

  const entityType = await createEntityType(db, null, {
    name: `third_party_ticket_create_test_${Date.now()}`,
    plural: "third_party_ticket_create_tests",
    allowCustomFields: true,
  });
  entityTypeId = entityType.id;

  const [workflow] = await db
    .insert(workflows)
    .values({
      tenantId: TENANT,
      entityTypeId,
      name: "3P Ticket Create Workflow",
      initialState: "open",
    })
    .returning({ id: workflows.id });
  workflowId = workflow!.id;

  await db.insert(workflowStates).values([
    { tenantId: TENANT, workflowId, name: "open", label: "Open", sortOrder: 0 },
    {
      tenantId: TENANT,
      workflowId,
      name: "closed",
      label: "Closed",
      isTerminal: true,
      sortOrder: 1,
    },
  ]);
});

afterAll(async () => {
  // admin_audit_log is append-only by design — app_user has no DELETE grant
  // on it (see @platform/audit's own module doc), so cleanup must go
  // through the bare/superuser db connection, same as
  // audit-log.isolation.test.ts's own teardown.
  await db.delete(adminAuditLog).where(eq(adminAuditLog.tenantId, TENANT));
  await db.delete(apiKeys).where(eq(apiKeys.id, API_KEY_ID));
  await db.delete(tenants).where(eq(tenants.id, TENANT));
});

type Vars = {
  Variables: { auth: AuthContext; actingPerson: ActingPersonContext };
};

function makeApp(auth: AuthContext, actingPerson: ActingPersonContext) {
  const app = new Hono<Vars>();
  app.use("*", async (c: Context<Vars>, next: Next) => {
    c.set("auth", auth);
    c.set("actingPerson", actingPerson);
    await next();
  });
  app.post("/", ...createThirdPartyTicketHandler);
  return app;
}

function apiKeyAuth(overrides: Partial<AuthContext> = {}): AuthContext {
  return {
    userId: "apikey:33333333-3333-3333-3333-333333333333",
    tenantId: TENANT,
    roles: ["entity:ticket:create"],
    email: "",
    displayName: "API Key 33333333",
    orgId: "org-121",
    ...overrides,
  };
}

const ACTING_PERSON: ActingPersonContext = {
  userId: "third-party-ticket-creator",
  email: "creator@example.com",
  displayName: "Third Party Creator",
  orgId: "org-121",
};

// assignedTo/dueDate are mandatory on every creation path (platform-wide
// invariant, see SYNC-TO-CURRENT-FORMAT.md's "current format" definition) --
// default valid values for tests unrelated to these two fields specifically.
// Relative, not a fixed date: a due date must be after the ticket's creation
// (entity-engine), so any fixed date eventually falls into the past.
const DUE_DATE = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
function ticketBody(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    workflowId,
    fields: {},
    assignedTo: "some-assignee",
    dueDate: DUE_DATE,
    remark: "default test remark",
    ...overrides,
  });
}

describe("POST /api/v1/tickets", () => {
  it("returns 400 when assignedTo is missing (mandatory field)", async () => {
    const app = makeApp(apiKeyAuth(), ACTING_PERSON);
    const res = await app.request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workflowId, fields: {}, dueDate: DUE_DATE }),
    });
    expect(res.status).toBe(400);
  });

  it("returns 400 when dueDate is missing (mandatory field)", async () => {
    const app = makeApp(apiKeyAuth(), ACTING_PERSON);
    const res = await app.request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        workflowId,
        fields: {},
        assignedTo: "some-assignee",
        remark: "a remark",
      }),
    });
    expect(res.status).toBe(400);
  });

  it("returns 400 when remark is missing (mandatory field)", async () => {
    const app = makeApp(apiKeyAuth(), ACTING_PERSON);
    const res = await app.request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        workflowId,
        fields: {},
        assignedTo: "some-assignee",
        dueDate: DUE_DATE,
      }),
    });
    expect(res.status).toBe(400);
  });

  it("creates a ticket into the workflow's initial state, ignoring any state field sent", async () => {
    const app = makeApp(apiKeyAuth(), ACTING_PERSON);
    const res = await app.request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: ticketBody({
        fields: { title: "Test ticket" },
        state: "closed",
        currentState: "closed",
      }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      data: { id: string; currentState: string; createdBy: string };
    };
    createdInstanceIds.push(body.data.id);
    expect(body.data.currentState).toBe("open");
    expect(body.data.createdBy).toBe(ACTING_PERSON.userId);
  });

  it("applies an assignee", async () => {
    const app = makeApp(apiKeyAuth(), ACTING_PERSON);
    const res = await app.request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: ticketBody({ assignedTo: "some-assignee" }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      data: { id: string; assignedTo: string };
    };
    createdInstanceIds.push(body.data.id);
    expect(body.data.assignedTo).toBe("some-assignee");
  });

  // Found via manual testing against a real client org's production
  // instance (on the sibling AuthNexus fork): assignedTo was stored
  // verbatim with zero validation, so a caller-supplied username silently
  // landed in assigned_to and never matched any real user in admin-ui's own
  // lookup (which keys strictly on userId) -- the ticket just looked
  // unassigned with no error anywhere.
  it("resolves a username (loginName) assignee to its canonical userId", async () => {
    const app = makeApp(apiKeyAuth(), ACTING_PERSON);
    const res = await app.request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: ticketBody({ assignedTo: "bob-username" }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      data: { id: string; assignedTo: string };
    };
    createdInstanceIds.push(body.data.id);
    expect(body.data.assignedTo).toBe("real-user-id-999");
  });

  // Policy (ported from the sibling AuthNexus fork, revised from an earlier
  // 422-on-failure design tried the same day): an unresolvable assignedTo
  // no longer blocks creation or shows up as a synchronous error -- the
  // ticket is always created (unassigned here), and the caller learns about
  // the failure only via a system-generated comment notifying the acting
  // person who created the ticket. See post-system-comment.ts for the full
  // rationale (this closes the fast, scriptable "does this identifier
  // exist" oracle a 422 response here would otherwise be).
  it("creates the ticket unassigned (never 422s) when assignedTo matches no real org member, and posts a System Agent reply notifying the creator", async () => {
    const app = makeApp(apiKeyAuth(), ACTING_PERSON);
    const res = await app.request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: ticketBody({ assignedTo: "totally-unknown-identifier-xyz" }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      data: { id: string; assignedTo: string | null };
    };
    createdInstanceIds.push(body.data.id);
    expect(body.data.assignedTo).toBeNull();

    const events = await withTenantContext(TENANT, (tx) =>
      tx
        .select({
          actorId: workflowEvents.actorId,
          metadata: workflowEvents.metadata,
        })
        .from(workflowEvents)
        .where(eq(workflowEvents.instanceId, body.data.id)),
    );
    const systemReply = events.find((e) => e.actorId === "system");
    expect(systemReply).toBeTruthy();
    expect(
      (systemReply?.metadata as { actorName?: string } | null)?.actorName,
    ).toBe("System");
    // No replyTo here -- this tree's schema has no remark field to seed a
    // host comment from, so the system comment is posted top-level and the
    // creator is notified via comment.mentioned instead of comment.replied.
    expect(
      (systemReply?.metadata as { replyTo?: string } | null)?.replyTo,
    ).toBeFalsy();

    const [mentionOutbox] = await withTenantContext(TENANT, (tx) =>
      tx
        .select({ payload: outboxEvents.payload })
        .from(outboxEvents)
        .where(eq(outboxEvents.eventType, "comment.mentioned")),
    );
    expect(
      (mentionOutbox?.payload as { mentionedUserIds?: string[] } | undefined)
        ?.mentionedUserIds,
    ).toEqual([ACTING_PERSON.userId]);
  });

  // #1473: a service is never an assignee. With an org mapping the lookup
  // matches only org members; without one, tickets.ts refuses the machine
  // prefixes itself instead of storing them verbatim.
  it("creates the ticket unassigned when assignedTo names a service (#1473)", async () => {
    const app = makeApp(apiKeyAuth(), ACTING_PERSON);
    const res = await app.request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: ticketBody({
        assignedTo: "service:22222222-2222-4222-8222-222222222222",
      }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      data: { id: string; assignedTo: string | null };
    };
    createdInstanceIds.push(body.data.id);
    expect(body.data.assignedTo).toBeNull();
  });

  it.each([
    "service:22222222-2222-4222-8222-222222222222",
    "SERVICE:22222222-2222-4222-8222-222222222222",
    "apikey:33333333-3333-3333-3333-333333333333",
  ])(
    "creates the ticket unassigned for %s when the tenant has no org mapping (#1473)",
    async (assignedTo) => {
      const app = makeApp(apiKeyAuth({ orgId: undefined }), ACTING_PERSON);
      const res = await app.request("/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: ticketBody({ assignedTo }),
      });
      expect(res.status).toBe(201);
      const body = (await res.json()) as {
        data: { id: string; assignedTo: string | null };
      };
      createdInstanceIds.push(body.data.id);
      expect(body.data.assignedTo).toBeNull();
    },
  );

  it("still stores a person's assignedTo verbatim when the tenant has no org mapping", async () => {
    const app = makeApp(apiKeyAuth({ orgId: undefined }), ACTING_PERSON);
    const res = await app.request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: ticketBody({ assignedTo: "plain-person-id" }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      data: { id: string; assignedTo: string | null };
    };
    createdInstanceIds.push(body.data.id);
    expect(body.data.assignedTo).toBe("plain-person-id");
  });

  it("records actor_type=api_key plus a populated acting_person_id distinct from actor_id", async () => {
    const app = makeApp(apiKeyAuth(), ACTING_PERSON);
    const res = await app.request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: ticketBody(),
    });
    const body = (await res.json()) as { data: { id: string } };
    createdInstanceIds.push(body.data.id);

    const [entry] = await withTenantContext(TENANT, (tx) =>
      tx
        .select({
          actorType: adminAuditLog.actorType,
          actorId: adminAuditLog.actorId,
          actingPersonId: adminAuditLog.actingPersonId,
        })
        .from(adminAuditLog)
        .where(
          and(
            eq(adminAuditLog.resourceId, body.data.id),
            eq(adminAuditLog.action, "created"),
          ),
        )
        .limit(1),
    );

    expect(entry?.actorType).toBe("api_key");
    expect(entry?.actingPersonId).toBe(ACTING_PERSON.userId);
    // Bug: createEntity's audit hook used to stamp actor_id with createdBy
    // (the acting person) instead of the key's own application-actor id,
    // even though actorType was correctly "api_key" — admin/third-party-
    // access-logs.ts then failed trying to look up that non-uuid person id
    // as an api_keys.id. actor_id must be the key, distinct from both
    // actor_type and acting_person_id above.
    expect(entry?.actorId).toBe("33333333-3333-3333-3333-333333333333");
    expect(entry?.actorId).not.toBe(ACTING_PERSON.userId);
  });

  // #1558: a service key has no OIDC client. Migration 0091's CHECK needs all
  // three origin columns or none, so the service's own identity stands in as
  // the client. Before the fix this insert failed the CHECK (a 500).
  it("creates a ticket for a service key, with the service as origin client and performer (#1558)", async () => {
    const serviceActor = "service:44444444-4444-4444-8444-444444444558";
    const app = makeApp(apiKeyAuth(), {
      userId: serviceActor,
      email: "",
      displayName: "Service",
      orgId: "org-121",
      isService: true,
      serviceSourceSlug: "assetflow",
    });
    const res = await app.request("/", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": `svc-origin-${Date.now()}`,
      },
      body: ticketBody({
        source: {
          contractVersion: 1,
          externalRef: `svc-origin-${Date.now()}`,
          sourceVersion: "v1",
          sourceRevision: 1,
        },
      }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { data: { id: string } };
    createdInstanceIds.push(body.data.id);

    const [row] = await withTenantContext(TENANT, (tx) =>
      tx
        .select({
          originMechanism: entityInstances.originMechanism,
          originOidcClientId: entityInstances.originOidcClientId,
          originPerformerUserId: entityInstances.originPerformerUserId,
        })
        .from(entityInstances)
        .where(
          and(
            eq(entityInstances.tenantId, TENANT),
            eq(entityInstances.id, body.data.id),
          ),
        ),
    );
    expect(row).toEqual({
      originMechanism: "api",
      originOidcClientId: serviceActor,
      originPerformerUserId: serviceActor,
    });
  });

  it("rejects a key without the entity:ticket:create scope", async () => {
    const app = makeApp(
      apiKeyAuth({ roles: ["entity:ticket:read"] }),
      ACTING_PERSON,
    );
    const res = await app.request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: ticketBody(),
    });
    expect(res.status).toBe(403);
  });

  it("rejects a fields payload containing a null byte", async () => {
    const app = makeApp(apiKeyAuth(), ACTING_PERSON);
    const res = await app.request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: ticketBody({
        fields: { title: `bad${String.fromCharCode(0)}value` },
      }),
    });
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe("VALIDATION_ERROR");
  });

  it("rejects a fields payload exceeding the size guard", async () => {
    const app = makeApp(apiKeyAuth(), ACTING_PERSON);
    const res = await app.request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: ticketBody({ fields: { blob: "x".repeat(200_000) } }),
    });
    expect(res.status).toBe(422);
  });

  it("rejects a fields payload nested deeper than the depth guard", async () => {
    let deeplyNested: unknown = "leaf";
    for (let i = 0; i < 12; i++) {
      deeplyNested = { nested: deeplyNested };
    }
    const app = makeApp(apiKeyAuth(), ACTING_PERSON);
    const res = await app.request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: ticketBody({ fields: { deep: deeplyNested } }),
    });
    expect(res.status).toBe(422);
  });

  it("returns 404 for a workflowId that doesn't belong to this tenant", async () => {
    const app = makeApp(apiKeyAuth(), ACTING_PERSON);
    const res = await app.request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: ticketBody({
        workflowId: "00000000-0000-4000-a000-000000000000",
      }),
    });
    expect(res.status).toBe(404);
  });

  it("rejects ticket creation with 422 VALIDATION_ERROR when fields contain reserved keys like __accessUsers (#524)", async () => {
    const app = makeApp(apiKeyAuth(), ACTING_PERSON);
    const res = await app.request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: ticketBody({
        fields: {
          title: "Injected ACL attempt",
          __accessUsers: {
            "attacker-id": { level: "read_write" },
          },
        },
      }),
    });
    expect(res.status).toBe(422);
    const body = (await res.json()) as {
      error: string;
      fields?: Array<{ field: string; code: string }>;
    };
    expect(body.error).toBe("VALIDATION_ERROR");
    expect(body.fields?.some((f) => f.field === "__accessUsers")).toBe(true);
  });

  // #1473 follow-up 1: a service key has no person behind it, so the
  // engine's "created" row names the service and keeps the key in metadata.
  // (Kept at the end of the describe, apart from PR 1560's service-key test
  // after the acting-person test, so the two PRs merge without a conflict.)
  it("records actor_type=service and actor_id=service:<id> for a service key, with the key id in metadata (#1473)", async () => {
    const serviceActor = "service:44444444-4444-4444-8444-444444444444";
    const app = makeApp(apiKeyAuth(), {
      userId: serviceActor,
      email: "",
      displayName: "AssetFlow maintenance",
      orgId: "org-121",
      isService: true,
      serviceSourceSlug: "assetflow",
    });
    const res = await app.request("/", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": `svc-audit-${Date.now()}`,
      },
      body: ticketBody({
        source: {
          contractVersion: 1,
          externalRef: `svc-audit-${Date.now()}`,
          sourceVersion: "v1",
          sourceRevision: 1,
        },
      }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { data: { id: string } };
    createdInstanceIds.push(body.data.id);

    const [entry] = await withTenantContext(TENANT, (tx) =>
      tx
        .select({
          actorType: adminAuditLog.actorType,
          actorId: adminAuditLog.actorId,
          actingPersonId: adminAuditLog.actingPersonId,
          metadata: adminAuditLog.metadata,
        })
        .from(adminAuditLog)
        .where(
          and(
            eq(adminAuditLog.resourceId, body.data.id),
            eq(adminAuditLog.action, "created"),
          ),
        )
        .limit(1),
    );
    expect(entry).toEqual({
      actorType: "service",
      actorId: serviceActor,
      actingPersonId: null,
      metadata: { apiKeyId: API_KEY_ID },
    });

    const [event] = await withTenantContext(TENANT, (tx) =>
      tx
        .select({
          triggeredBy: workflowEvents.triggeredBy,
          metadata: workflowEvents.metadata,
        })
        .from(workflowEvents)
        // The create event, not the remark comment's event that follows it.
        .where(
          and(
            eq(workflowEvents.instanceId, body.data.id),
            isNull(workflowEvents.fromState),
          ),
        )
        .limit(1),
    );
    expect(event?.triggeredBy).toBe("api");
    // The create event names the service and the key, as a sub-ticket's does.
    expect(event?.metadata).toMatchObject({
      type: "create",
      actorType: "service",
      apiKeyId: API_KEY_ID,
    });
  });
});
