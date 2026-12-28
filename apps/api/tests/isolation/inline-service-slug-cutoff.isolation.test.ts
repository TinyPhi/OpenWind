/**
 * PR #1705 re-review (abmish R3-2): a released source slug claimed again by
 * inline service registration (POST /api-keys with serviceName + sourceSlug)
 * keeps the transfer cutoff, so the new service cannot write to work items that
 * closed before it claimed the slug (integration contract D3 / R2).
 *
 * Real Postgres, RLS and app_user enforced. Release and registration run through
 * their real handlers; the comment request carries the service context that
 * dual-identity loads from registered_services, read back from the stored row.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import { and, eq, sql } from "drizzle-orm";
import {
  db,
  tenants,
  apiKeys,
  registeredServices,
  entityInstances,
  adminAuditLog,
  withTenantContext,
} from "@platform/db";
import { createEntityType } from "@platform/entity-engine";
import { createWorkflow, addWorkflowState } from "@platform/workflow-engine";
import type { AuthContext, ActingPersonContext } from "@platform/auth";
import { createApiKeyHandler } from "../../src/routes/api-keys/create.js";
import { releaseRegisteredServiceSlugHandler } from "../../src/routes/api-keys/registered-services.js";
import { createThirdPartyCommentHandler } from "../../src/routes/third-party/comments.js";
import { lockSlugItemsForClaim } from "../../src/routes/api-keys/slug-claim-cutoff.js";

const TENANT = "eeeeeeee-1705-4000-e000-000000000031";
const SLUG = "assetflow";
const OTHER_SLUG = "fleetsync";

let entityTypeId: string;
let workflowId: string;
let oldServiceId: string;
let closedItemId: string;

type Vars = {
  Variables: { auth: AuthContext; actingPerson: ActingPersonContext };
};

function makeAdminApp(): Hono<Vars> {
  const app = new Hono<Vars>();
  app.use("*", async (c: Context<Vars>, next: Next) => {
    c.set("auth", {
      tenantId: TENANT,
      userId: "isolation-test-admin",
      roles: ["admin"],
      email: "admin@example.com",
    });
    await next();
  });
  app.post("/api-keys", ...createApiKeyHandler);
  app.post(
    "/api-keys/services/:id/release-slug",
    ...releaseRegisteredServiceSlugHandler,
  );
  return app;
}

function makeServiceApp(service: {
  id: string;
  sourceSlug: string | null;
  sourceSlugTransferredAt: Date | null;
}): Hono<Vars> {
  const app = new Hono<Vars>();
  app.use("*", async (c: Context<Vars>, next: Next) => {
    c.set("auth", {
      userId: "apikey:eeeeeeee-1705-4000-e000-0000000000b1",
      tenantId: TENANT,
      roles: ["entity:ticket:comment"],
      email: "",
      displayName: "API Key",
    });
    c.set("actingPerson", {
      userId: `service:${service.id}`,
      email: "",
      displayName: "Successor service",
      orgId: undefined,
      isService: true,
      serviceSourceSlug: service.sourceSlug,
      serviceSlugTransferredAt: service.sourceSlugTransferredAt,
    });
    await next();
  });
  app.post("/tickets/:id/comments", ...createThirdPartyCommentHandler);
  return app;
}

// requireIntrospection() exempts sk_-prefixed bearer tokens from live Zitadel
// introspection, as in the other api-keys isolation tests.
const ADMIN_HEADERS = {
  "Content-Type": "application/json",
  Authorization: "Bearer sk_isolation_test_bypass",
};

function registerInline(serviceName: string, sourceSlug: string) {
  return makeAdminApp().request("/api-keys", {
    method: "POST",
    headers: ADMIN_HEADERS,
    body: JSON.stringify({
      name: `${serviceName} key`,
      keyKind: "service",
      scopes: ["entity:ticket:comment"],
      serviceName,
      serviceContactEmail: "ops@successor.example",
      sourceSlug,
    }),
  });
}

async function storedService(sourceSlug: string): Promise<{
  id: string;
  sourceSlug: string | null;
  sourceSlugTransferredAt: Date | null;
}> {
  const [row] = await withTenantContext(TENANT, (tx) =>
    tx
      .select({
        id: registeredServices.id,
        sourceSlug: registeredServices.sourceSlug,
        sourceSlugTransferredAt: registeredServices.sourceSlugTransferredAt,
      })
      .from(registeredServices)
      .where(
        and(
          eq(registeredServices.tenantId, TENANT),
          eq(registeredServices.sourceSlug, sourceSlug),
        ),
      )
      .limit(1),
  );
  if (!row) throw new Error(`no registered service holds ${sourceSlug}`);
  return row;
}

async function insertSourceItem(
  sourceSystem: string,
  state: "open" | "closed",
  externalRef: string,
): Promise<{ id: string; closedAt: Date | null }> {
  const [row] = await withTenantContext(TENANT, (tx) =>
    tx
      .insert(entityInstances)
      .values({
        tenantId: TENANT,
        entityTypeId,
        workflowId,
        currentState: state,
        fields: {},
        sourceSystem,
        externalRef,
        sourceVersion: "v1",
        sourceRevision: 1,
      })
      .returning({
        id: entityInstances.id,
        closedAt: entityInstances.closedAt,
      }),
  );
  if (!row) throw new Error("entity instance insert failed");
  return row;
}

function postComment(
  service: Awaited<ReturnType<typeof storedService>>,
  instanceId: string,
) {
  return makeServiceApp(service).request(`/tickets/${instanceId}/comments`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: "update from the successor service" }),
  });
}

beforeAll(async () => {
  await db.insert(tenants).values({
    id: TENANT,
    name: "Inline Slug Cutoff Tenant",
    slug: `inline-slug-cutoff-${TENANT}`,
  });
  const entityType = await createEntityType(db, null, {
    name: `inline_slug_cutoff_test_${Date.now()}`,
    plural: "inline_slug_cutoff_tests",
    allowCustomFields: true,
  });
  entityTypeId = entityType.id;
  const workflow = await createWorkflow(db, TENANT, "test-actor", {
    entityTypeId,
    name: `inline_slug_cutoff_workflow_${Date.now()}`,
    initialState: "open",
  });
  workflowId = workflow.id;
  const actor = { userId: "test-actor", isGlobalAdmin: true };
  await addWorkflowState(db, TENANT, workflowId, actor, {
    name: "open",
    label: "Open",
    isTerminal: false,
    sortOrder: 0,
  });
  await addWorkflowState(db, TENANT, workflowId, actor, {
    name: "closed",
    label: "Closed",
    isTerminal: true,
    sortOrder: 1,
  });

  const [oldService] = await withTenantContext(TENANT, (tx) =>
    tx
      .insert(registeredServices)
      .values({
        tenantId: TENANT,
        name: "AssetFlow (old)",
        sourceSlug: SLUG,
        contactEmail: "ops@old.example",
        status: "active",
      })
      .returning({ id: registeredServices.id }),
  );
  if (!oldService) throw new Error("registered service insert failed");
  oldServiceId = oldService.id;

  const closed = await insertSourceItem(SLUG, "closed", "AF-1");
  if (!closed.closedAt) {
    throw new Error("closed_at trigger did not stamp the terminal item");
  }
  closedItemId = closed.id;
});

afterAll(async () => {
  await withTenantContext(TENANT, async (tx) => {
    await tx.delete(apiKeys).where(eq(apiKeys.tenantId, TENANT));
    await tx
      .delete(registeredServices)
      .where(eq(registeredServices.tenantId, TENANT));
  });
  await db.delete(adminAuditLog).where(eq(adminAuditLog.tenantId, TENANT));
  await db.delete(tenants).where(eq(tenants.id, TENANT));
});

describe("release then inline registration keeps the slug transfer cutoff (#1705), real Postgres", () => {
  it("stamps sourceSlugTransferredAt when the claimed slug has closed items", async () => {
    const release = await makeAdminApp().request(
      `/api-keys/services/${oldServiceId}/release-slug`,
      { method: "POST", headers: ADMIN_HEADERS },
    );
    expect(release.status).toBe(200);

    const res = await registerInline("AssetFlow (new)", SLUG);
    expect(res.status).toBe(201);

    const successor = await storedService(SLUG);
    expect(successor.id).not.toBe(oldServiceId);
    expect(successor.sourceSlugTransferredAt).toBeInstanceOf(Date);
  });

  it("refuses the successor a write to an item closed before the claim", async () => {
    const successor = await storedService(SLUG);

    const res = await postComment(successor, closedItemId);
    expect(res.status).toBe(403);
    const json = (await res.json()) as { error: string };
    expect(json.error).toBe("SOURCE_TRANSFERRED_READ_ONLY");
  });

  it("still lets the successor write to an item opened after the claim", async () => {
    const successor = await storedService(SLUG);
    const open = await insertSourceItem(SLUG, "open", "AF-2");

    const res = await postComment(successor, open.id);
    expect(res.status).toBe(201);
  });

  it("sets no cutoff when the claimed slug has no closed items", async () => {
    const res = await registerInline("FleetSync", OTHER_SLUG);
    expect(res.status).toBe(201);

    const service = await storedService(OTHER_SLUG);
    expect(service.sourceSlugTransferredAt).toBeNull();
  });
});

describe("a close in flight during an inline claim (#1705 review G-2), real Postgres", () => {
  const RACE_SLUG = "racecheck";

  it("waits for the close and stamps a cutoff after it, so the item stays read-only", async () => {
    const item = await insertSourceItem(RACE_SLUG, "open", "RC-1");

    // Close the item and hold the transaction open, so its row lock is held while
    // the claim runs.
    let releaseClose!: () => void;
    const closeGate = new Promise<void>((resolve) => {
      releaseClose = resolve;
    });
    let closeLocked!: () => void;
    const closeHoldsLock = new Promise<void>((resolve) => {
      closeLocked = resolve;
    });
    const closing = withTenantContext(TENANT, async (tx) => {
      await tx
        .update(entityInstances)
        .set({ currentState: "closed" })
        .where(
          and(
            eq(entityInstances.id, item.id),
            eq(entityInstances.tenantId, TENANT),
          ),
        );
      closeLocked();
      await closeGate;
    });
    await closeHoldsLock;

    let claimSettled = false;
    const claim = registerInline("RaceCheck", RACE_SLUG).then((res) => {
      claimSettled = true;
      return res;
    });
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(claimSettled).toBe(false);

    releaseClose();
    await closing;
    const res = await claim;
    expect(res.status).toBe(201);

    const service = await storedService(RACE_SLUG);
    const [closed] = await withTenantContext(TENANT, (tx) =>
      tx
        .select({ closedAt: entityInstances.closedAt })
        .from(entityInstances)
        .where(
          and(
            eq(entityInstances.id, item.id),
            eq(entityInstances.tenantId, TENANT),
          ),
        ),
    );
    expect(closed?.closedAt).toBeInstanceOf(Date);
    expect(service.sourceSlugTransferredAt).toBeInstanceOf(Date);
    expect(closed!.closedAt!.getTime()).toBeLessThanOrEqual(
      service.sourceSlugTransferredAt!.getTime(),
    );

    const comment = await postComment(service, item.id);
    expect(comment.status).toBe(403);
    const json = (await comment.json()) as { error: string };
    expect(json.error).toBe("SOURCE_TRANSFERRED_READ_ONLY");
  });
});

describe("lockSlugItemsForClaim locks only open items (#1753 review G-2), real Postgres", () => {
  const LOCK_SLUG = "lockscope";

  it("leaves a closed item unlocked and holds a share lock on an open one", async () => {
    const closed = await insertSourceItem(LOCK_SLUG, "closed", "LS-1");
    const open = await insertSourceItem(LOCK_SLUG, "open", "LS-2");

    let releaseClaim!: () => void;
    const claimGate = new Promise<void>((resolve) => {
      releaseClaim = resolve;
    });
    let claimLocked!: (result: { hasClosedItems: boolean }) => void;
    const claimHoldsLocks = new Promise<{ hasClosedItems: boolean }>(
      (resolve) => {
        claimLocked = resolve;
      },
    );
    const claiming = withTenantContext(TENANT, async (tx) => {
      const result = await lockSlugItemsForClaim(tx, TENANT, LOCK_SLUG);
      claimLocked(result);
      await claimGate;
    });

    try {
      const result = await claimHoldsLocks;
      expect(result.hasClosedItems).toBe(true);

      const tryLock = (id: string) =>
        withTenantContext(TENANT, (tx) =>
          tx.execute(
            sql`SELECT id FROM entity_instances WHERE id = ${id} AND tenant_id = ${TENANT} FOR UPDATE NOWAIT`,
          ),
        );
      await expect(tryLock(closed.id)).resolves.toBeDefined();
      await expect(tryLock(open.id)).rejects.toMatchObject({
        cause: expect.objectContaining({ code: "55P03" }),
      });
    } finally {
      releaseClaim();
      await claiming;
    }
  });
});
