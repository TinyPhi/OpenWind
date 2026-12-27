import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";
import type { Context, Next } from "hono";

const mockActingPerson = {
  userId: "service:svc-1",
  isService: true,
};

vi.mock("@platform/auth", () => ({
  requireAuth:
    () =>
    async (c: Context<{ Variables: Record<string, unknown> }>, next: Next) => {
      c.set("auth", {
        tenantId: "t-1",
        orgId: "org-1",
        userId: "apikey:key-1",
        roles: [
          "entity:ticket:create",
          "entity:ticket:comment",
          "entity:ticket:transition",
        ],
      });
      await next();
    },
  requireActingPerson:
    () =>
    async (c: Context<{ Variables: Record<string, unknown> }>, next: Next) => {
      c.set("actingPerson", mockActingPerson);
      await next();
    },
}));

vi.mock("./require-ticket-scope.js", () => ({
  requireTicketScope: () => async (_c: Context, next: Next) => {
    await next();
  },
}));

const mockMentionAdd = vi.fn();
vi.mock("../../lib/mention-resolution-queue.js", () => ({
  mentionResolutionQueue: {
    add: (...args: unknown[]) => mockMentionAdd(...args),
  },
}));

const mockResolveOrigin = vi.fn(async () => null);
vi.mock("../../lib/resolve-origin-oidc-client-id.js", () => ({
  resolveOriginOidcClientId: (...args: unknown[]) => mockResolveOrigin(...args),
}));

vi.mock("../../lib/application-actor-id.js", () => ({
  applicationActorIdFromUserId: (userId: string) =>
    userId.startsWith("apikey:") ? userId.slice("apikey:".length) : userId,
}));

vi.mock("../../lib/entity-access.js", () => ({
  hasEntityCommentAccessFull: vi.fn(async () => true),
  hasEntityAccess: vi.fn(async () => true),
  isTransferredClosedItem: vi.fn(() => false),
}));

vi.mock("../../lib/transition-access.js", () => ({
  hasTransitionAccess: vi.fn(async () => true),
}));

vi.mock("../../lib/idempotency.js", () => ({
  isIdempotencyStatus: (s: number) => s >= 200 && s < 600,
  withIdempotency: async (
    _ctx: unknown,
    _payload: unknown,
    fn: () => Promise<{ status: number; body: unknown }>,
  ) => fn(),
}));

vi.mock("./attachments-reference.js", () => ({
  MAX_ATTACHMENTS_PER_TICKET: 10,
  AttachmentReferenceError: class AttachmentReferenceError extends Error {
    status = 400;
    body = {};
  },
  referenceAttachments: vi.fn(async () => undefined),
}));

vi.mock("@platform/audit", () => ({
  writeAuditEntry: vi.fn(async () => undefined),
}));

vi.mock("@platform/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock("@platform/db", () => {
  const rows = async () => [
    {
      id: "11111111-1111-4111-8111-111111111111",
      workflowId: "22222222-2222-4222-8222-222222222222",
      currentState: "open",
      assignedTo: null,
      createdBy: "service:svc-1",
      fields: {},
    },
  ];
  const tx = {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: rows,
          // The transitions route locks the row first (T0).
          for: () => ({ limit: rows }),
        }),
      }),
    }),
    insert: () => ({
      values: () => ({
        returning: async () => [{ id: "evt-1" }],
      }),
    }),
  };
  return {
    db: {},
    entityInstances: {},
    workflowEvents: {},
    outboxEvents: {},
    withTenantContext: (_tenantId: string, fn: (t: unknown) => unknown) =>
      fn(tx),
  };
});

// T20: the route no longer refuses a service caller itself; the engine's servicePermitted guard
// does. The engine is stubbed so this suite checks what the route hands it and how it maps the
// refusal; the guard itself is covered in packages/workflow-engine/src/engine.test.ts.
const mockExecuteTransition = vi.fn();
vi.mock("@platform/workflow-engine", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  executeTransition: (...args: unknown[]) => mockExecuteTransition(...args),
}));

vi.mock("@platform/entity-engine", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getEntity: vi.fn(async () => ({
    id: "11111111-1111-4111-8111-111111111111",
    workflowId: "22222222-2222-4222-8222-222222222222",
    currentState: "open",
    createdBy: "service:svc-1",
    assignedTo: null,
    fields: {},
  })),
}));

import { WorkflowError } from "@platform/workflow-engine";
import { executeThirdPartyTransitionHandler } from "./transitions.js";
import { createThirdPartyTicketHandler } from "./tickets.js";
import { createThirdPartyCommentHandler } from "./comments.js";
import { createThirdPartyChildHandler } from "./children.js";

const TICKET_ID = "11111111-1111-4111-8111-111111111111";
const WORKFLOW_ID = "22222222-2222-4222-8222-222222222222";
const TRANSITION_ID = "33333333-3333-4333-8333-333333333333";

function makeApp() {
  const app = new Hono();
  app.post("/tickets", ...createThirdPartyTicketHandler);
  app.post("/tickets/:id/children", ...createThirdPartyChildHandler);
  app.post("/tickets/:id/transitions", ...executeThirdPartyTransitionHandler);
  app.post("/tickets/:id/comments", ...createThirdPartyCommentHandler);
  return app;
}

describe("third-party routes — service caller behavior (#1473 PR 2 / #1508)", () => {
  beforeEach(() => {
    mockActingPerson.userId = "service:svc-1";
    mockActingPerson.isService = true;
    mockMentionAdd.mockClear();
    mockResolveOrigin.mockClear();
    mockExecuteTransition.mockReset();
  });

  it("hands the service actor id to the engine and returns 403 when the transition is not service-permitted", async () => {
    mockExecuteTransition.mockRejectedValueOnce(
      new WorkflowError("TRANSITION_FORBIDDEN", {
        reason: "SERVICE_NOT_PERMITTED",
      }),
    );
    const res = await makeApp().request(`/tickets/${TICKET_ID}/transitions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ transitionId: TRANSITION_ID }),
    });
    expect(res.status).toBe(403);
    const json = await res.json();
    expect(json.error).toBe("TRANSITION_FORBIDDEN");
    expect(mockExecuteTransition).toHaveBeenCalledWith(
      expect.anything(),
      "t-1",
      expect.objectContaining({
        transitionId: TRANSITION_ID,
        actorId: "service:svc-1",
      }),
    );
  });

  it("lets a service caller make a service-permitted transition (201)", async () => {
    mockExecuteTransition.mockResolvedValueOnce({
      id: "evt-1",
      toState: "in_progress",
    });
    const res = await makeApp().request(`/tickets/${TICKET_ID}/transitions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ transitionId: TRANSITION_ID }),
    });
    expect(res.status).toBe(201);
  });

  it("requires Idempotency-Key header for service caller on ticket create (400)", async () => {
    const res = await makeApp().request("/tickets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        workflowId: WORKFLOW_ID,
        fields: {},
        assignedTo: "u-1",
        dueDate: "2027-01-01T00:00:00.000Z",
        remark: "Created by service",
      }),
    });
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toBe("IDEMPOTENCY_KEY_REQUIRED");
    expect(mockResolveOrigin).not.toHaveBeenCalled();
  });

  it("requires Idempotency-Key header for service caller on sub-ticket create (400, ADR-012 S8)", async () => {
    const res = await makeApp().request(`/tickets/${TICKET_ID}/children`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        entityTypeId: WORKFLOW_ID,
        fields: {},
        assignedTo: "u-1",
        dueDate: "2027-01-01T00:00:00.000Z",
        remark: "Sub-ticket created by service",
      }),
    });
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toBe("IDEMPOTENCY_KEY_REQUIRED");
    expect(mockResolveOrigin).not.toHaveBeenCalled();
  });

  it("skips mention resolution queue when a service caller posts a comment (S6)", async () => {
    const res = await makeApp().request(`/tickets/${TICKET_ID}/comments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: "Ping @alice",
        mentions: ["alice@example.com"],
      }),
    });
    expect(res.status).toBe(201);
    expect(mockResolveOrigin).not.toHaveBeenCalled();
    expect(mockMentionAdd).not.toHaveBeenCalled();
  });
});
