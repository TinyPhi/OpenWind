/**
 * #1340 (review of #1351): the three routes that attach a file to a record or a comment decide through
 * `isServableScanStatus`. With scanning on (SKIP_AV_SCAN is false in the test environment) a file stored
 * as `unscanned` is refused by every one of them with FILE_NOT_READY, and a `clean` file is not. Real
 * Postgres; the real handlers behind a fake auth context.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import {
  db,
  tenants,
  entityTypes,
  entityInstances,
  workflows,
  workflowStates,
  workflowEvents,
  files,
  outboxEvents,
} from "@platform/db";
import type { AuthContext } from "@platform/auth";
import { createAttachmentHandler } from "../../src/routes/entities/create-attachment.js";
import { addCommentHandler } from "../../src/routes/entities/add-comment.js";
import { addCommentAttachmentHandler } from "../../src/routes/entities/add-comment-attachment.js";

const TENANT = "aaaaaaaa-1351-4000-a000-000000000001";
const USER = "attach-admin";

let instanceId = "";
let commentEventId = "";
let unscannedFileId = "";
let cleanFileId = "";
let entityTypeId = "";
let workflowId = "";

function app(): Hono {
  const a = new Hono<{ Variables: { auth: AuthContext } }>();
  a.use("*", async (c: Context, next: Next) => {
    c.set("auth", {
      userId: USER,
      tenantId: TENANT,
      roles: ["admin"],
      email: "admin@example.invalid",
      displayName: "Admin",
    } as AuthContext);
    await next();
  });
  a.post("/:id/attachments", ...createAttachmentHandler);
  a.post("/:id/comments", ...addCommentHandler);
  a.post("/:id/comments/:eventId/attachments", ...addCommentAttachmentHandler);
  return a;
}

const post = (path: string, body: unknown): Promise<Response> =>
  app().request(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

async function newFile(scanStatus: string): Promise<string> {
  const [row] = await db
    .insert(files)
    .values({
      tenantId: TENANT,
      moduleSlug: "helpdesk",
      entityId: null,
      originalName: `${scanStatus}.pdf`,
      storageKey: `${TENANT}/helpdesk/${scanStatus}-${Date.now()}.pdf`,
      mimeType: "application/pdf",
      sizeBytes: 10,
      scanStatus,
      uploadedBy: USER,
    })
    .returning({ id: files.id });
  if (!row) throw new Error("file insert failed");
  return row.id;
}

beforeAll(async () => {
  await db
    .insert(tenants)
    .values({ id: TENANT, name: "#1351", slug: `attach-unscanned-${TENANT}` });
  const [et] = await db
    .insert(entityTypes)
    .values({
      tenantId: null,
      name: `att_${Date.now()}`,
      plural: `atts_${Date.now()}`,
      allowCustomFields: true,
    })
    .returning();
  if (!et) throw new Error("entity type insert failed");
  entityTypeId = et.id;
  const [wf] = await db
    .insert(workflows)
    .values({
      tenantId: TENANT,
      entityTypeId,
      name: `Attach ${Date.now()}`,
      initialState: "open",
    })
    .returning({ id: workflows.id });
  if (!wf) throw new Error("workflow insert failed");
  workflowId = wf.id;
  await db.insert(workflowStates).values({
    tenantId: TENANT,
    workflowId,
    name: "open",
    label: "Open",
    sortOrder: 0,
  });
  const [inst] = await db
    .insert(entityInstances)
    .values({
      tenantId: TENANT,
      entityTypeId,
      workflowId,
      currentState: "open",
      fields: {},
      createdBy: USER,
    })
    .returning({ id: entityInstances.id });
  if (!inst) throw new Error("instance insert failed");
  instanceId = inst.id;
  const [ev] = await db
    .insert(workflowEvents)
    .values({
      tenantId: TENANT,
      instanceId,
      workflowId,
      fromState: "open",
      toState: "open",
      triggeredBy: "user",
      actorId: USER,
      comment: "a comment",
      metadata: { type: "comment" },
    })
    .returning({ id: workflowEvents.id });
  if (!ev) throw new Error("event insert failed");
  commentEventId = ev.id;
  unscannedFileId = await newFile("unscanned");
  cleanFileId = await newFile("clean");
});

afterAll(async () => {
  await db.delete(outboxEvents).where(eq(outboxEvents.tenantId, TENANT));
  await db.delete(files).where(eq(files.tenantId, TENANT));
  await db.delete(workflowEvents).where(eq(workflowEvents.tenantId, TENANT));
  await db.delete(entityInstances).where(eq(entityInstances.tenantId, TENANT));
  await db
    .delete(workflowStates)
    .where(inArray(workflowStates.workflowId, [workflowId]));
  await db.delete(workflows).where(eq(workflows.tenantId, TENANT));
  await db.delete(entityTypes).where(eq(entityTypes.id, entityTypeId));
  await db.delete(tenants).where(eq(tenants.id, TENANT));
});

describe("an unscanned file on a server that scans is refused by every attach route", () => {
  it("POST /:id/attachments", async () => {
    const res = await post(`/${instanceId}/attachments`, {
      fileId: unscannedFileId,
    });
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: string }).error).toBe(
      "FILE_NOT_READY",
    );
  });

  it("POST /:id/comments with the file", async () => {
    const res = await post(`/${instanceId}/comments`, {
      text: "with a file",
      fileIds: [unscannedFileId],
    });
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: string }).error).toBe(
      "FILE_NOT_READY",
    );
  });

  it("POST /:id/comments/:eventId/attachments", async () => {
    const res = await post(
      `/${instanceId}/comments/${commentEventId}/attachments`,
      { fileId: unscannedFileId },
    );
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: string }).error).toBe(
      "FILE_NOT_READY",
    );
  });
});

describe("the same routes accept a clean file (the control)", () => {
  it("POST /:id/attachments", async () => {
    const res = await post(`/${instanceId}/attachments`, {
      fileId: cleanFileId,
    });
    expect(res.status).toBeLessThan(300);
  });
});
