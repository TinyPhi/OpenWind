import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";
import type { Context, Next } from "hono";

// #1473 follow-up 1: a third-party call made with a service key is audited as
// the registered service (actor_type 'service', actor_id 'service:<id>'),
// with the key id in metadata.apiKeyId and no acting person. A person-backed
// key keeps actor_type 'api_key', the key id as actor and the person as
// acting_person_id. One test per third-party route that writes an audit row.

const KEY_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SERVICE_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const SERVICE_ACTOR = `service:${SERVICE_ID}`;
const PERSON_ID = "person-1";
const TENANT_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const TICKET_ID = "11111111-1111-4111-8111-111111111111";
const WORKFLOW_ID = "22222222-2222-4222-8222-222222222222";
const TRANSITION_ID = "33333333-3333-4333-8333-333333333333";
const ATTACHMENT_ID = "44444444-4444-4444-8444-444444444444";
const ENTITY_TYPE_ID = "55555555-5555-4555-8555-555555555555";

const actingPerson: {
  userId: string;
  isService?: boolean;
  serviceSourceSlug?: string;
} = {
  userId: SERVICE_ACTOR,
  isService: true,
  serviceSourceSlug: "assetflow",
};

function asService(): void {
  actingPerson.userId = SERVICE_ACTOR;
  actingPerson.isService = true;
  actingPerson.serviceSourceSlug = "assetflow";
}
function asPerson(): void {
  actingPerson.userId = PERSON_ID;
  delete actingPerson.isService;
  delete actingPerson.serviceSourceSlug;
}

vi.mock("@platform/auth", () => ({
  requireAuth:
    () =>
    async (c: Context<{ Variables: Record<string, unknown> }>, next: Next) => {
      c.set("auth", {
        tenantId: TENANT_ID,
        orgId: "org-1",
        userId: `apikey:${KEY_ID}`,
        roles: [],
      });
      await next();
    },
  requireActingPerson:
    () =>
    async (c: Context<{ Variables: Record<string, unknown> }>, next: Next) => {
      c.set("actingPerson", { ...actingPerson });
      await next();
    },
}));

vi.mock("./require-ticket-scope.js", () => ({
  requireTicketScope: () => async (_c: Context, next: Next) => {
    await next();
  },
}));

vi.mock("../../lib/application-actor-id.js", () => ({
  applicationActorIdFromUserId: (userId: string) =>
    userId.slice("apikey:".length),
}));

const access = vi.hoisted(() => ({ allowed: true }));
vi.mock("../../lib/entity-access.js", () => ({
  hasEntityAccess: vi.fn(async () => access.allowed),
  hasEntityCommentAccessFull: vi.fn(async () => access.allowed),
  isTransferredClosedItem: vi.fn(() => false),
}));
vi.mock("../../lib/transition-access.js", () => ({
  hasTransitionAccess: vi.fn(async () => access.allowed),
}));

vi.mock("../../lib/idempotency.js", () => ({
  isIdempotencyStatus: (s: number) => s >= 200 && s < 600,
  withIdempotency: async (
    _ctx: unknown,
    _payload: unknown,
    fn: () => Promise<{ status: number; body: unknown }>,
  ) => fn(),
}));

vi.mock("../../lib/resolve-origin-oidc-client-id.js", () => ({
  resolveOriginOidcClientId: vi.fn(async () => "oidc-client-1"),
}));
vi.mock("../../lib/resolve-org-member.js", () => ({
  isMachineActorId: () => false,
  resolveOrgMemberUserId: vi.fn(async () => ({ ok: true, userId: "u-1" })),
}));
vi.mock("@platform/org-directory", () => ({
  findActivePersonByVerifiedEmail: vi.fn(async () => ({
    matched: true,
    userId: "u-1",
    name: "User One",
    email: "u1@example.com",
  })),
}));
vi.mock("../../lib/redact-entity-fields.js", () => ({
  redactEntityFieldsForThirdParty: vi.fn(
    async (_tx: unknown, _t: string, _e: string, fields: unknown) => fields,
  ),
}));
vi.mock("../../lib/post-remark-comment.js", () => ({
  postRemarkComment: vi.fn(async () => undefined),
}));
vi.mock("../../lib/post-system-comment.js", () => ({
  postSystemComment: vi.fn(async () => undefined),
}));
vi.mock("../../lib/mention-resolution-queue.js", () => ({
  mentionResolutionQueue: { add: vi.fn() },
}));

const writeAuditEntry = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@platform/audit", () => ({ writeAuditEntry }));

vi.mock("@platform/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock("@platform/files", () => ({
  FileError: class FileError extends Error {},
  getFileStream: vi.fn(async () => {
    const { Readable } = await import("node:stream");
    return {
      stream: Readable.from([Buffer.from("x")]),
      originalName: "a.txt",
      mimeType: "text/plain",
      sizeBytes: 1,
    };
  }),
}));

const engine = vi.hoisted(() => ({
  createEntity: vi.fn(),
  getEntity: vi.fn(),
  listEntities: vi.fn(),
  listEntityFields: vi.fn(),
  createChildRelation: vi.fn(),
}));
vi.mock("@platform/entity-engine", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ...engine,
}));

const workflowEngine = vi.hoisted(() => ({
  getWorkflow: vi.fn(),
  listWorkflowsSummary: vi.fn(),
  executeTransition: vi.fn(),
  isWorkflowAdmin: vi.fn(() => true),
}));
vi.mock("@platform/workflow-engine", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ...workflowEngine,
}));

// A chainable stand-in for a Drizzle transaction: every builder call returns
// the chain, and awaiting it resolves to the next queued result set.
const dbResults = vi.hoisted(() => ({ queue: [] as unknown[][] }));
vi.mock("@platform/db", () => {
  function chain(): unknown {
    const target = (): unknown => chain();
    return new Proxy(target, {
      get(_t, prop) {
        if (prop === "then") {
          const rows = dbResults.queue.shift() ?? [];
          return (resolve: (v: unknown) => void) => resolve(rows);
        }
        return () => chain();
      },
    });
  }
  const tx = new Proxy(
    {},
    {
      get: () => () => chain(),
    },
  );
  return {
    db: {},
    attachments: {},
    entityInstances: {},
    entityFields: {},
    workflowEvents: {},
    outboxEvents: {},
    withTenantContext: (_tenantId: string, fn: (t: unknown) => unknown) =>
      fn(tx),
  };
});

import { WorkflowError } from "@platform/workflow-engine";
import { listThirdPartyWorkflowsHandler } from "./workflows.js";
import { getThirdPartyWorkflowFieldsHandler } from "./workflow-fields.js";
import {
  getThirdPartyTicketHandler,
  createThirdPartyTicketHandler,
} from "./tickets.js";
import { listThirdPartyTicketsHandler } from "./list-tickets.js";
import { createThirdPartyCommentHandler } from "./comments.js";
import { createThirdPartyChildHandler } from "./children.js";
import { executeThirdPartyTransitionHandler } from "./transitions.js";
import { downloadAttachmentHandler } from "./attachments-download.js";
import { referenceAttachments } from "./attachments-reference.js";

function makeApp(): Hono {
  const app = new Hono();
  app.get("/workflows", ...listThirdPartyWorkflowsHandler);
  app.get(
    "/workflows/:workflowId/fields",
    ...getThirdPartyWorkflowFieldsHandler,
  );
  app.get("/workflows/:workflowId/tickets", ...listThirdPartyTicketsHandler);
  app.post("/tickets", ...createThirdPartyTicketHandler);
  app.get("/tickets/:id", ...getThirdPartyTicketHandler);
  app.post("/tickets/:id/transitions", ...executeThirdPartyTransitionHandler);
  app.post("/tickets/:id/comments", ...createThirdPartyCommentHandler);
  app.post("/tickets/:id/children", ...createThirdPartyChildHandler);
  app.get("/attachments/:id/download", ...downloadAttachmentHandler);
  return app;
}

const SERVICE_ACTOR_FIELDS = {
  actorId: SERVICE_ACTOR,
  actorType: "service",
  actingPersonId: undefined,
};
const PERSON_ACTOR_FIELDS = {
  actorId: KEY_ID,
  actorType: "api_key",
  actingPersonId: PERSON_ID,
};

type AuditRow = Record<string, unknown>;

function auditRow(action: string): AuditRow {
  const calls = writeAuditEntry.mock.calls as unknown as [unknown, AuditRow][];
  const row = calls.map(([, input]) => input).find((i) => i.action === action);
  if (!row) throw new Error(`no audit row with action ${action}`);
  return row;
}

const ticketInstance = {
  id: TICKET_ID,
  entityTypeId: ENTITY_TYPE_ID,
  workflowId: WORKFLOW_ID,
  currentState: "open",
  assignedTo: null,
  createdBy: SERVICE_ACTOR,
  fields: {},
};

beforeEach(() => {
  writeAuditEntry.mockClear();
  dbResults.queue = [];
  access.allowed = true;
  asService();
  engine.getEntity.mockResolvedValue(ticketInstance);
  engine.createEntity.mockResolvedValue(ticketInstance);
  engine.listEntities.mockResolvedValue({ data: [], nextCursor: null });
  engine.listEntityFields.mockResolvedValue([]);
  engine.createChildRelation.mockResolvedValue({ instance: ticketInstance });
  workflowEngine.getWorkflow.mockResolvedValue({
    id: WORKFLOW_ID,
    entityTypeId: ENTITY_TYPE_ID,
    name: "wf",
    states: [],
  });
  workflowEngine.listWorkflowsSummary.mockResolvedValue([]);
  workflowEngine.executeTransition.mockResolvedValue({ id: "evt-1" });
});

describe("third-party audit attribution for a service key (#1473)", () => {
  it("GET /workflows: workflow.listed is written as the service", async () => {
    const res = await makeApp().request("/workflows");
    expect(res.status).toBe(200);
    expect(auditRow("workflow.listed")).toMatchObject({
      ...SERVICE_ACTOR_FIELDS,
      metadata: { apiKeyId: KEY_ID },
    });
  });

  it("GET /workflows/:id/fields: workflow_fields.listed is written as the service", async () => {
    const res = await makeApp().request(`/workflows/${WORKFLOW_ID}/fields`);
    expect(res.status).toBe(200);
    expect(auditRow("workflow_fields.listed")).toMatchObject({
      ...SERVICE_ACTOR_FIELDS,
      metadata: { apiKeyId: KEY_ID },
    });
  });

  it("GET /workflows/:id/tickets: ticket.listed is written as the service", async () => {
    dbResults.queue.push([]); // entity_fields sensitivity rows
    const res = await makeApp().request(`/workflows/${WORKFLOW_ID}/tickets`);
    expect(res.status).toBe(200);
    expect(auditRow("ticket.listed")).toMatchObject({
      ...SERVICE_ACTOR_FIELDS,
      metadata: { apiKeyId: KEY_ID },
    });
  });

  it("GET /tickets/:id: ticket.viewed and ticket.view_denied are written as the service", async () => {
    let res = await makeApp().request(`/tickets/${TICKET_ID}`);
    expect(res.status).toBe(200);
    expect(auditRow("ticket.viewed")).toMatchObject({
      ...SERVICE_ACTOR_FIELDS,
      resourceId: TICKET_ID,
      metadata: { apiKeyId: KEY_ID },
    });

    access.allowed = false;
    res = await makeApp().request(`/tickets/${TICKET_ID}`);
    expect(res.status).toBe(404);
    expect(auditRow("ticket.view_denied")).toMatchObject({
      ...SERVICE_ACTOR_FIELDS,
      metadata: { apiKeyId: KEY_ID },
    });
  });

  it("POST /tickets: the engine's created row is attributed to the service with the key id", async () => {
    const res = await makeApp().request("/tickets", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "idem-1",
      },
      body: JSON.stringify({
        workflowId: WORKFLOW_ID,
        assignedTo: "u-1",
        dueDate: "2027-01-01T00:00:00.000Z",
        remark: "Created by service",
        source: {
          contractVersion: 1,
          externalRef: "ASSET-1",
          sourceVersion: "v1",
          sourceRevision: 1,
        },
      }),
    });
    expect(res.status).toBe(201);
    expect(engine.createEntity).toHaveBeenCalledWith(
      expect.anything(),
      TENANT_ID,
      expect.objectContaining({
        ...SERVICE_ACTOR_FIELDS,
        auditMetadata: { apiKeyId: KEY_ID },
      }),
    );
    // No OIDC client for a service: its own identity is the origin client (#1558).
    expect(engine.createEntity).toHaveBeenCalledWith(
      expect.anything(),
      TENANT_ID,
      expect.objectContaining({
        originMechanism: "api",
        originOidcClientId: SERVICE_ACTOR,
        originPerformerUserId: SERVICE_ACTOR,
      }),
    );
  });

  it("POST /tickets/:id/comments: comment.created and comment.access_denied are written as the service", async () => {
    dbResults.queue.push([ticketInstance], [{ id: "evt-1" }]);
    let res = await makeApp().request(`/tickets/${TICKET_ID}/comments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "hello" }),
    });
    expect(res.status).toBe(201);
    expect(auditRow("comment.created")).toMatchObject({
      ...SERVICE_ACTOR_FIELDS,
      metadata: { eventId: "evt-1", apiKeyId: KEY_ID },
    });

    access.allowed = false;
    dbResults.queue.push([ticketInstance]);
    res = await makeApp().request(`/tickets/${TICKET_ID}/comments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "hello" }),
    });
    expect(res.status).toBe(404);
    expect(auditRow("comment.access_denied")).toMatchObject({
      ...SERVICE_ACTOR_FIELDS,
      metadata: { apiKeyId: KEY_ID },
    });
  });

  it("POST /tickets/:id/children: child.created and child.access_denied are written as the service", async () => {
    const body = JSON.stringify({
      entityTypeId: ENTITY_TYPE_ID,
      assignedTo: "u-1",
      dueDate: "2027-01-01T00:00:00.000Z",
      remark: "Sub-ticket by service",
    });
    const headers = {
      "Content-Type": "application/json",
      "Idempotency-Key": "idem-2",
    };
    dbResults.queue.push([ticketInstance]);
    let res = await makeApp().request(`/tickets/${TICKET_ID}/children`, {
      method: "POST",
      headers,
      body,
    });
    expect(res.status).toBe(201);
    expect(auditRow("child.created")).toMatchObject({
      ...SERVICE_ACTOR_FIELDS,
      metadata: { parentId: TICKET_ID, apiKeyId: KEY_ID },
    });
    // The engine's create event names the same actor as the audit row.
    const childInput = engine.createChildRelation.mock.lastCall?.[2] as
      | Record<string, unknown>
      | undefined;
    expect(childInput).toMatchObject({
      actorType: "service",
      auditMetadata: { apiKeyId: KEY_ID },
    });
    expect(childInput?.["actingPersonId"]).toBeUndefined();

    access.allowed = false;
    dbResults.queue.push([ticketInstance]);
    res = await makeApp().request(`/tickets/${TICKET_ID}/children`, {
      method: "POST",
      headers,
      body,
    });
    expect(res.status).toBe(404);
    expect(auditRow("child.access_denied")).toMatchObject({
      ...SERVICE_ACTOR_FIELDS,
      metadata: { apiKeyId: KEY_ID },
    });
  });

  // T20 (#1505): the route passes a service to the engine, which refuses an
  // unflagged transition and allows a flagged one.
  it("POST /tickets/:id/transitions: an unflagged transition refuses a service and writes no api_key row", async () => {
    workflowEngine.executeTransition.mockRejectedValueOnce(
      new WorkflowError("TRANSITION_FORBIDDEN", {
        transitionId: TRANSITION_ID,
        reason: "SERVICE_NOT_PERMITTED",
      }),
    );
    dbResults.queue.push([ticketInstance]);
    const res = await makeApp().request(`/tickets/${TICKET_ID}/transitions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ transitionId: TRANSITION_ID }),
    });
    expect(res.status).toBe(403);
    const rows = writeAuditEntry.mock.calls as unknown as [unknown, AuditRow][];
    expect(rows.filter(([, r]) => r.actorType === "api_key")).toHaveLength(0);
  });

  it("POST /tickets/:id/transitions: transition.executed is written as the service", async () => {
    workflowEngine.executeTransition.mockResolvedValueOnce({ id: "event-1" });
    dbResults.queue.push([ticketInstance]);
    const res = await makeApp().request(`/tickets/${TICKET_ID}/transitions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ transitionId: TRANSITION_ID }),
    });
    expect(res.status).toBe(201);
    expect(workflowEngine.executeTransition.mock.lastCall?.[2]).toMatchObject({
      actorId: SERVICE_ACTOR,
    });
    expect(auditRow("transition.executed")).toMatchObject({
      ...SERVICE_ACTOR_FIELDS,
      metadata: {
        transitionId: TRANSITION_ID,
        eventId: "event-1",
        apiKeyId: KEY_ID,
      },
    });
  });

  it("GET /attachments/:id/download: attachment.downloaded and download_denied are written as the service", async () => {
    const attachmentRow = {
      filesId: "f-1",
      boundAt: new Date(),
      ticketId: TICKET_ID,
    };
    dbResults.queue.push([attachmentRow], [ticketInstance]);
    let res = await makeApp().request(`/attachments/${ATTACHMENT_ID}/download`);
    expect(res.status).toBe(200);
    expect(auditRow("attachment.downloaded")).toMatchObject({
      ...SERVICE_ACTOR_FIELDS,
      resourceId: ATTACHMENT_ID,
      metadata: { apiKeyId: KEY_ID },
    });

    access.allowed = false;
    dbResults.queue.push([attachmentRow], [ticketInstance]);
    res = await makeApp().request(`/attachments/${ATTACHMENT_ID}/download`);
    expect(res.status).toBe(404);
    expect(auditRow("attachment.download_denied")).toMatchObject({
      ...SERVICE_ACTOR_FIELDS,
      metadata: { apiKeyId: KEY_ID },
    });
  });

  it("referenceAttachments: attachment.referenced and reference_denied are written as the service", async () => {
    const tx = {
      select: () => ({
        from: () => ({
          where: async () => [
            {
              id: ATTACHMENT_ID,
              status: "uploaded",
              boundAt: new Date(),
              ticketId: TICKET_ID,
            },
          ],
        }),
      }),
    };
    await referenceAttachments(
      tx as never, // a minimal select chain is all this path reads
      TENANT_ID,
      TICKET_ID,
      [ATTACHMENT_ID],
      SERVICE_ACTOR,
      KEY_ID,
      true,
    );
    expect(auditRow("attachment.referenced")).toMatchObject({
      ...SERVICE_ACTOR_FIELDS,
      metadata: { attachmentIds: [ATTACHMENT_ID], apiKeyId: KEY_ID },
    });

    const emptyTx = {
      select: () => ({ from: () => ({ where: async () => [] }) }),
    };
    await expect(
      referenceAttachments(
        emptyTx as never, // as above
        TENANT_ID,
        TICKET_ID,
        [ATTACHMENT_ID],
        SERVICE_ACTOR,
        KEY_ID,
        true,
      ),
    ).rejects.toThrow();
    expect(auditRow("attachment.reference_denied")).toMatchObject({
      ...SERVICE_ACTOR_FIELDS,
      metadata: { attachmentIds: [ATTACHMENT_ID], apiKeyId: KEY_ID },
    });
  });
});

describe("third-party audit attribution for a person-backed key is unchanged", () => {
  beforeEach(() => {
    asPerson();
  });

  it("GET /tickets/:id: ticket.viewed keeps the key as actor and the person as acting_person_id", async () => {
    const res = await makeApp().request(`/tickets/${TICKET_ID}`);
    expect(res.status).toBe(200);
    const row = auditRow("ticket.viewed");
    expect(row).toMatchObject(PERSON_ACTOR_FIELDS);
    expect(row.metadata).toBeUndefined();
  });

  it("POST /tickets/:id/transitions: transition.executed keeps the key attribution", async () => {
    dbResults.queue.push([ticketInstance]);
    const res = await makeApp().request(`/tickets/${TICKET_ID}/transitions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ transitionId: TRANSITION_ID }),
    });
    expect(res.status).toBe(201);
    expect(auditRow("transition.executed")).toMatchObject({
      ...PERSON_ACTOR_FIELDS,
      metadata: { transitionId: TRANSITION_ID, eventId: "evt-1" },
    });
  });

  it("POST /tickets: createEntity keeps the key attribution", async () => {
    const res = await makeApp().request("/tickets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        workflowId: WORKFLOW_ID,
        assignedTo: "u-1",
        dueDate: "2027-01-01T00:00:00.000Z",
        remark: "Created by person",
      }),
    });
    expect(res.status).toBe(201);
    expect(engine.createEntity).toHaveBeenLastCalledWith(
      expect.anything(),
      TENANT_ID,
      expect.objectContaining({
        ...PERSON_ACTOR_FIELDS,
        auditMetadata: undefined,
        originMechanism: "api",
        originOidcClientId: "oidc-client-1",
        originPerformerUserId: PERSON_ID,
      }),
    );
  });
});
