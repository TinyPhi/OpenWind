/**
 * GET /entities/:id/next-steps (ADR-033, docs/specs/next-steps.md), against real Postgres.
 *
 * Every engine call goes through withTenantContext, so RLS is active as app_user. The workflow:
 *   draft  -> review  submit    agent; needs the `evidence` file and `lines` rows
 *   review -> final   approve   finance; the creator may not approve
 *   review -> draft   withdraw  anyone; only the creator
 *   review -> final   peek      anyone; reads `__accessUsers`, a field no caller can read
 *   final  -> done    close     finance
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Hono } from "hono";
import { eq } from "drizzle-orm";
import {
  db,
  withTenantContext,
  withEventLogMaintenanceContext,
  entityFields,
  entityInstances,
  entityTypes,
  files,
  workflows,
  workflowStates,
  workflowTransitions,
  workflowEvents,
} from "@platform/db";
import type { AuthContext } from "@platform/auth";
import {
  executeTransition,
  getNextSteps,
  WorkflowError,
} from "@platform/workflow-engine";
import {
  nextStepsHandler,
  NextStepsResponseSchema,
} from "../../src/routes/entities/next-steps.js";
import { addCommentAttachmentHandler } from "../../src/routes/entities/add-comment-attachment.js";

const TENANT = "ffffffff-1582-4000-a000-000000000001";
const OTHER_TENANT = "ffffffff-1582-4000-b000-000000000002";

const CREATOR = "u-1582-creator";
const FINANCE = "u-1582-finance";

let entityTypeId: string;
let workflowId: string;
const ids: Record<string, string> = {};
const instanceIds: string[] = [];

type Body = {
  data: ReturnType<typeof NextStepsResponseSchema.parse>;
};

function appFor(auth: AuthContext): Hono {
  const app = new Hono<{ Variables: { auth: AuthContext } }>();
  app.get(
    "/:id/next-steps",
    async (c, next) => {
      c.set("auth", auth);
      await next();
    },
    ...nextStepsHandler,
  );
  return app;
}

function caller(
  userId: string,
  roles: string[],
  tenantId = TENANT,
): AuthContext {
  return { userId, tenantId, roles, email: "", displayName: userId };
}

async function ask(auth: AuthContext, instanceId: string) {
  const res = await appFor(auth).request(`/${instanceId}/next-steps`);
  return { res, text: await res.clone().text() };
}

async function answer(auth: AuthContext, instanceId: string): Promise<Body> {
  const { res, text } = await ask(auth, instanceId);
  expect(res.status, text).toBe(200);
  return JSON.parse(text) as Body;
}

async function newInstance(
  state: string,
  fields: Record<string, unknown> = {},
  tenantId = TENANT,
): Promise<string> {
  const [row] = await db
    .insert(entityInstances)
    .values({
      tenantId,
      entityTypeId,
      workflowId: tenantId === TENANT ? workflowId : otherWorkflowId,
      currentState: state,
      fields,
      createdBy: CREATOR,
    })
    .returning({ id: entityInstances.id });
  if (!row) throw new Error("instance insert failed");
  instanceIds.push(row.id);
  return row.id;
}

let otherWorkflowId: string;

async function newFile(
  entityId: string | null,
  scanStatus: string,
): Promise<string> {
  const [row] = await db
    .insert(files)
    .values({
      tenantId: TENANT,
      moduleSlug: "isolation-next-steps",
      entityId,
      originalName: "evidence.pdf",
      storageKey: `isolation/${Math.random().toString(36).slice(2)}`,
      mimeType: "application/pdf",
      sizeBytes: 10,
      scanStatus,
      uploadedBy: CREATOR,
    })
    .returning({ id: files.id });
  if (!row) throw new Error("file insert failed");
  return row.id;
}

function submit(instanceId: string, roles = ["agent"]) {
  return withTenantContext(TENANT, (tx) =>
    executeTransition(tx, TENANT, {
      instanceId,
      transitionId: ids["submit"] ?? "",
      actorId: CREATOR,
      actorRoles: roles,
    }),
  );
}

async function refusal(p: Promise<unknown>): Promise<WorkflowError | null> {
  try {
    await p;
    return null;
  } catch (err) {
    return err instanceof WorkflowError ? err : null;
  }
}

async function cleanTenantData(tenantId: string): Promise<void> {
  try {
    await withEventLogMaintenanceContext(tenantId, (tx) =>
      tx.delete(workflowEvents).where(eq(workflowEvents.tenantId, tenantId)),
    );
  } catch {
    await db
      .delete(workflowEvents)
      .where(eq(workflowEvents.tenantId, tenantId));
  }
  await db.delete(files).where(eq(files.tenantId, tenantId));
  await db
    .delete(entityInstances)
    .where(eq(entityInstances.tenantId, tenantId));
  await db
    .delete(workflowTransitions)
    .where(eq(workflowTransitions.tenantId, tenantId));
  await db.delete(workflowStates).where(eq(workflowStates.tenantId, tenantId));
  await db.delete(workflows).where(eq(workflows.tenantId, tenantId));
}

beforeAll(async () => {
  for (const tenantId of [TENANT, OTHER_TENANT]) {
    await cleanTenantData(tenantId);
  }
  const ts = Date.now();
  const [et] = await db
    .insert(entityTypes)
    .values({
      tenantId: null,
      name: `isolation_next_steps_${ts}`,
      plural: `isolation_next_steps_${ts}s`,
      allowCustomFields: true,
    })
    .returning({ id: entityTypes.id });
  if (!et) throw new Error("entity type insert failed");
  entityTypeId = et.id;
  await db.insert(entityFields).values([
    {
      entityTypeId,
      tenantId: null,
      name: "evidence",
      label: "Evidence",
      fieldType: "file",
    },
    {
      entityTypeId,
      tenantId: null,
      name: "lines",
      label: "Lines",
      fieldType: "line_items",
    },
  ]);

  for (const tenantId of [TENANT, OTHER_TENANT]) {
    const [wf] = await db
      .insert(workflows)
      .values({
        tenantId,
        entityTypeId,
        name: "Next steps workflow",
        initialState: "draft",
      })
      .returning({ id: workflows.id });
    if (!wf) throw new Error("workflow insert failed");
    if (tenantId === TENANT) workflowId = wf.id;
    else otherWorkflowId = wf.id;

    await db.insert(workflowStates).values(
      ["draft", "review", "final", "done"].map((name, i) => ({
        tenantId,
        workflowId: wf.id,
        name,
        label: `State ${name}`,
        isTerminal: name === "done",
        sortOrder: i,
      })),
    );
    const base = {
      tenantId,
      workflowId: wf.id,
      requiresComment: false,
      requiresFields: [] as string[],
    };
    const rows = await db
      .insert(workflowTransitions)
      .values([
        {
          ...base,
          fromState: "draft",
          toState: "review",
          label: "submit",
          allowedRoles: ["agent"],
          requiresFields: ["evidence", "lines"],
        },
        {
          ...base,
          fromState: "review",
          toState: "final",
          label: "approve",
          allowedRoles: ["finance"],
          conditions: { op: "actor_not_creator" },
        },
        {
          ...base,
          fromState: "review",
          toState: "draft",
          label: "withdraw",
          allowedRoles: [],
          conditions: { op: "actor_is_creator" },
        },
        {
          ...base,
          fromState: "review",
          toState: "final",
          label: "peek",
          allowedRoles: [],
          conditions: { op: "eq", field: "__accessUsers", value: "x" },
        },
        {
          ...base,
          fromState: "final",
          toState: "done",
          label: "close",
          allowedRoles: ["finance"],
        },
      ])
      .returning({
        id: workflowTransitions.id,
        label: workflowTransitions.label,
      });
    if (tenantId === TENANT) {
      for (const r of rows) ids[r.label ?? ""] = r.id;
    }
  }
});

afterAll(async () => {
  for (const tenantId of [TENANT, OTHER_TENANT]) {
    await cleanTenantData(tenantId);
  }
  await db
    .delete(entityFields)
    .where(eq(entityFields.entityTypeId, entityTypeId));
  await db.delete(entityTypes).where(eq(entityTypes.id, entityTypeId));
});

describe("GET /entities/:id/next-steps", () => {
  it("returns a needs_input step that names each unfilled required field", async () => {
    const id = await newInstance("draft");
    const body = await answer(caller(CREATOR, ["agent"]), id);
    expect(NextStepsResponseSchema.safeParse(body.data).success).toBe(true);
    expect(body.data.state).toEqual({
      name: "draft",
      label: "State draft",
      isFinal: false,
    });
    const [step] = body.data.steps;
    expect(body.data.steps).toHaveLength(1);
    expect(step?.status).toBe("needs_input");
    expect(step?.requirements).toEqual([
      expect.objectContaining({
        kind: "field",
        name: "evidence",
        label: "Evidence",
        fieldType: "file",
        satisfied: false,
      }),
      expect.objectContaining({ name: "lines", satisfied: false }),
    ]);
  });

  it("shows a pending file as waiting for the scan, then ready once it is clean and the table has a row, and executeTransition agrees", async () => {
    const id = await newInstance("draft");
    const fileId = await newFile(id, "pending");
    await db
      .update(entityInstances)
      .set({ fields: { evidence: fileId, lines: [{ id: "r1" }] } })
      .where(eq(entityInstances.id, id));

    const pending = await answer(caller(CREATOR, ["agent"]), id);
    expect(pending.data.steps[0]?.status).toBe("needs_input");
    expect(pending.data.steps[0]?.requirements[0]).toEqual(
      expect.objectContaining({ satisfied: false, waitingForScan: true }),
    );
    expect((await refusal(submit(id)))?.code).toBe("REQUIRED_FIELDS_MISSING");

    await db
      .update(files)
      .set({ scanStatus: "clean" })
      .where(eq(files.id, fileId));
    const clean = await answer(caller(CREATOR, ["agent"]), id);
    expect(clean.data.steps[0]?.status).toBe("ready");
    expect(await refusal(submit(id))).toBeNull();
  });

  it("does not let another record's clean file or a quarantined file fill the field", async () => {
    const other = await newInstance("draft");
    const foreign = await newFile(other, "clean");
    const id = await newInstance("draft", {
      evidence: foreign,
      lines: [{ id: "r1" }],
    });
    const body = await answer(caller(CREATOR, ["agent"]), id);
    expect(body.data.steps[0]?.status).toBe("needs_input");
    expect((await refusal(submit(id)))?.code).toBe("REQUIRED_FIELDS_MISSING");

    const bad = await newFile(id, "quarantined");
    await db
      .update(entityInstances)
      .set({ fields: { evidence: bad, lines: [{ id: "r1" }] } })
      .where(eq(entityInstances.id, id));
    const after = await answer(caller(CREATOR, ["agent"]), id);
    expect(after.data.steps[0]?.status).toBe("needs_input");
    expect((await refusal(submit(id)))?.code).toBe("REQUIRED_FIELDS_MISSING");
  });

  it("never lists a step the caller's role cannot take, and the engine refuses it with ROLE_MISSING", async () => {
    const id = await newInstance("review");
    const body = await answer(caller(CREATOR, ["agent"]), id);
    const labels = body.data.steps.map((s) => s.label);
    expect(labels).not.toContain("approve");
    expect(labels).toEqual(expect.arrayContaining(["withdraw", "peek"]));
    expect(body.data.waitingOn?.someoneElse).toBe(true);

    const err = await refusal(
      withTenantContext(TENANT, (tx) =>
        executeTransition(tx, TENANT, {
          instanceId: id,
          transitionId: ids["approve"] ?? "",
          actorId: CREATOR,
          actorRoles: ["agent"],
        }),
      ),
    );
    expect(err?.code).toBe("TRANSITION_FORBIDDEN");
    expect(err?.meta?.["reason"]).toBe("ROLE_MISSING");
  });

  it("names the creator rule for the creator who holds the role, and the engine gives the same code", async () => {
    const id = await newInstance("review");
    const body = await answer(caller(CREATOR, ["agent", "finance"]), id);
    const approve = body.data.steps.find((s) => s.label === "approve");
    expect(approve?.status).toBe("blocked");
    expect(approve?.blockedBy).toEqual([{ code: "CREATOR_RULE" }]);

    const err = await refusal(
      withTenantContext(TENANT, (tx) =>
        executeTransition(tx, TENANT, {
          instanceId: id,
          transitionId: ids["approve"] ?? "",
          actorId: CREATOR,
          actorRoles: ["agent", "finance"],
        }),
      ),
    );
    expect(err?.code).toBe("CONDITION_NOT_MET");
    expect(err?.meta?.["reason"]).toBe("CREATOR_RULE");

    const other = await answer(caller(FINANCE, ["agent", "finance"]), id);
    expect(other.data.steps.find((s) => s.label === "approve")?.status).toBe(
      "ready",
    );
  });

  it("gives a caller who can take no step the state and a generic waiting line, with no step label or role name", async () => {
    const id = await newInstance("final");
    const { res, text } = await ask(caller(CREATOR, ["user"]), id);
    expect(res.status).toBe(200);
    const body = JSON.parse(text) as Body;
    expect(body.data.steps).toEqual([]);
    expect(body.data.waitingOn).toEqual({
      roles: null,
      anyone: false,
      assignee: null,
      someoneElse: true,
    });
    expect(text).not.toContain("close");
    expect(text).not.toContain("finance");
  });

  it("returns one fixed answer for a condition on a field the caller cannot read, whatever it holds", async () => {
    const a = await newInstance("review", { __accessUsers: "x" });
    const b = await newInstance("review", { __accessUsers: "y" });
    const stepA = (await answer(caller(CREATOR, ["agent"]), a)).data.steps.find(
      (s) => s.label === "peek",
    );
    const stepB = (await answer(caller(CREATOR, ["agent"]), b)).data.steps.find(
      (s) => s.label === "peek",
    );
    expect(stepA?.status).toBe("blocked");
    expect(stepA?.blockedBy).toEqual([{ code: "CONDITION_NOT_MET" }]);
    expect({ ...stepA, transitionId: "" }).toEqual({
      ...stepB,
      transitionId: "",
    });
  });

  it("answers 404 with the missing-record body for another tenant's record and for an unknown id", async () => {
    const id = await newInstance("draft");
    const unknown = await ask(
      caller(CREATOR, ["agent"], OTHER_TENANT),
      "00000000-0000-4000-8000-00000000dead",
    );
    const cross = await ask(caller(CREATOR, ["agent"], OTHER_TENANT), id);
    expect(cross.res.status).toBe(404);
    expect(unknown.res.status).toBe(404);
    expect(cross.text).toBe(unknown.text);
  });

  it("takes no parameter that asks for another person's answer", async () => {
    const id = await newInstance("review");
    const res = await appFor(caller(CREATOR, ["agent"])).request(
      `/${id}/next-steps?roles=finance&actorId=${FINANCE}&userId=${FINANCE}`,
    );
    const body = (await res.json()) as Body;
    expect(res.status).toBe(200);
    expect(body.data.steps.map((s) => s.label)).not.toContain("approve");
  });

  it("runs the same number of queries however many transitions leave the state", async () => {
    const count = async (instanceId: string): Promise<number> => {
      let n = 0;
      await withTenantContext(TENANT, async (tx) => {
        const counted = new Proxy(tx, {
          get(target, prop) {
            const value: unknown = Reflect.get(target, prop, target);
            if (prop === "select" || prop === "selectDistinct") n += 1;
            return typeof value === "function"
              ? (value as (...a: unknown[]) => unknown).bind(target)
              : value;
          },
        });
        await getNextSteps(counted, TENANT, instanceId, {
          actorId: CREATOR,
          roles: ["agent"],
          skipAvScan: false,
        });
      });
      return n;
    };
    const few = await count(await newInstance("final"));
    const many = await count(await newInstance("review"));
    expect(many).toBe(few);
  });
});

describe("a comment attachment never fills a required file field (ADR-033 R5)", () => {
  async function newComment(instanceId: string): Promise<string> {
    const [row] = await db
      .insert(workflowEvents)
      .values({
        tenantId: TENANT,
        instanceId,
        workflowId,
        fromState: "draft",
        toState: "draft",
        triggeredBy: "user",
        actorId: CREATOR,
        eventType: "comment.created",
        metadata: { type: "comment" },
      })
      .returning({ id: workflowEvents.id });
    if (!row) throw new Error("comment insert failed");
    return row.id;
  }

  function attach(instanceId: string, eventId: string, fileId: string) {
    const app = new Hono<{ Variables: { auth: AuthContext } }>();
    app.post(
      "/:id/comments/:eventId/attachments",
      async (c, next) => {
        c.set("auth", caller(CREATOR, ["agent"]));
        await next();
      },
      ...addCommentAttachmentHandler,
    );
    return app.request(`/${instanceId}/comments/${eventId}/attachments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fileId }),
    });
  }

  it("keeps the step needs_input and refuses the transition when the field names a comment's file", async () => {
    const id = await newInstance("draft");
    const fileId = await newFile(id, "clean");
    const res = await attach(id, await newComment(id), fileId);
    expect(res.status).toBe(201);
    await db
      .update(entityInstances)
      .set({ fields: { evidence: fileId, lines: [{ id: "r1" }] } })
      .where(eq(entityInstances.id, id));

    const [step] = (await answer(caller(CREATOR, ["agent"]), id)).data.steps;
    expect(step?.status).toBe("needs_input");
    expect((await refusal(submit(id)))?.code).toBe("REQUIRED_FIELDS_MISSING");
  });

  it("refuses to attach to a comment a file that a record field already names", async () => {
    const id = await newInstance("draft");
    const fileId = await newFile(id, "clean");
    await db
      .update(entityInstances)
      .set({ fields: { evidence: fileId, lines: [{ id: "r1" }] } })
      .where(eq(entityInstances.id, id));

    const res = await attach(id, await newComment(id), fileId);
    expect(res.status).toBe(409);
    const [step] = (await answer(caller(CREATOR, ["agent"]), id)).data.steps;
    expect(step?.status).toBe("ready");
  });
});
