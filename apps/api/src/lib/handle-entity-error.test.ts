import { describe, it, expect, vi } from "vitest";
import { Hono } from "hono";
import { EntityError, ValidationError } from "@platform/entity-engine";
import { WorkflowError } from "@platform/workflow-engine";
import { handleEntityError } from "./handle-entity-error.js";

vi.mock("@platform/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

function makeApp(thrownError: unknown) {
  const app = new Hono();
  app.get("/test", (c) => {
    try {
      throw thrownError;
    } catch (err) {
      return handleEntityError(c, err);
    }
  });
  return app;
}

// What Drizzle throws when the one-open-work-item-per-source-pair index refuses a write: the
// postgres-js error, with its code and constraint name, in .cause.
function openSourceRefViolation(
  constraint = "entity_instances_open_source_ref_uidx",
): Error {
  return new Error("Failed query", {
    cause: Object.assign(new Error("duplicate key value"), {
      code: "23505",
      constraint_name: constraint,
    }),
  });
}

describe("handleEntityError", () => {
  it("returns 409 STATE_CHANGE_NOT_ALLOWED when a record's step is written directly", async () => {
    const res = await makeApp(
      new EntityError("STATE_CHANGE_NOT_ALLOWED", { instanceId: "i-1" }),
    ).request("/test");

    expect(res.status).toBe(409);
    const json = (await res.json()) as { error: string; message: string };
    expect(json.error).toBe("STATE_CHANGE_NOT_ALLOWED");
    expect(json.message).not.toContain("i-1");
  });

  it("returns 409 FIELD_IN_USE and lists what still uses the field (#1247)", async () => {
    const references = [
      {
        kind: "automation_rule",
        id: "r-1",
        name: "Escalate big deals",
        detail: "condition",
      },
    ];
    const res = await makeApp(
      new EntityError("FIELD_IN_USE", { fieldId: "f-1", references }),
    ).request("/test");

    expect(res.status).toBe(409);
    const json = (await res.json()) as {
      error: string;
      message: string;
      references: unknown;
    };
    expect(json.error).toBe("FIELD_IN_USE");
    expect(json.references).toEqual(references);
    expect(json.message).not.toContain("f-1");
    expect(json.message).toBe(
      "Cannot delete: still used by Escalate big deals (condition). Remove it there first.",
    );
  });

  it("names at most five references in the FIELD_IN_USE message and counts the rest (#1247)", async () => {
    const references = Array.from({ length: 7 }, (_, i) => ({
      kind: "automation_rule",
      id: `r-${i}`,
      name: `Rule ${i}`,
      detail: "condition",
    }));
    const res = await makeApp(
      new EntityError("FIELD_IN_USE", { fieldId: "f-1", references }),
    ).request("/test");
    const json = (await res.json()) as {
      message: string;
      references: unknown[];
    };
    expect(json.message).toContain("Rule 4 (condition), and 2 more.");
    expect(json.message).not.toContain("Rule 5");
    expect(json.references).toHaveLength(7);
  });

  it("returns 409 FIELD_LIMIT_EXCEEDED naming the limit (#1250)", async () => {
    const res = await makeApp(
      new EntityError("FIELD_LIMIT_EXCEEDED", {
        entityTypeId: "e-1",
        limit: 200,
        current: 200,
      }),
    ).request("/test");

    expect(res.status).toBe(409);
    const json = (await res.json()) as {
      error: string;
      message: string;
      limit: number;
    };
    expect(json.error).toBe("FIELD_LIMIT_EXCEEDED");
    expect(json.limit).toBe(200);
    expect(json.message).toContain("maximum of 200 fields");
    expect(json.message).not.toContain("e-1");
  });

  it("says a platform field cannot be changed, and keeps the plain message for a system field (#1311)", async () => {
    const platform = await makeApp(
      new EntityError("SYSTEM_FIELD_IMMUTABLE", {
        fieldId: "f-1",
        platformField: true,
      }),
    ).request("/test");
    expect(platform.status).toBe(422);
    const platformJson = (await platform.json()) as { message: string };
    expect(platformJson.message).toContain("Platform fields");
    expect(platformJson.message).not.toContain("f-1");

    const system = await makeApp(
      new EntityError("SYSTEM_FIELD_IMMUTABLE", { fieldId: "f-2" }),
    ).request("/test");
    expect(((await system.json()) as { message: string }).message).toBe(
      "System fields cannot be deleted",
    );
  });

  it("returns 422 EXPECTED_REV_REQUIRED naming the table, and 409 STALE_WRITE with the current revision (#1259)", async () => {
    const missing = await makeApp(
      new EntityError("EXPECTED_REV_REQUIRED", { fields: ["used"] }),
    ).request("/test");
    expect(missing.status).toBe(422);
    expect(await missing.json()).toMatchObject({
      error: "EXPECTED_REV_REQUIRED",
      fields: ["used"],
    });

    const stale = await makeApp(
      new EntityError("STALE_WRITE", { field: "used", currentRev: 4 }),
    ).request("/test");
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({
      error: "STALE_WRITE",
      field: "used",
      currentRev: 4,
    });
  });

  it("returns 422 for a ValidationError", async () => {
    const res = await makeApp(
      new ValidationError([{ field: "x", code: "invalid", message: "bad" }]),
    ).request("/test");

    expect(res.status).toBe(422);
    const json = await res.json();
    expect(json.error).toBe("VALIDATION_ERROR");
  });

  it("returns 404 for EntityError ENTITY_NOT_FOUND", async () => {
    const res = await makeApp(new EntityError("ENTITY_NOT_FOUND")).request(
      "/test",
    );

    expect(res.status).toBe(404);
  });

  it("returns 404, not 500, for WorkflowError WORKFLOW_NOT_FOUND (#184)", async () => {
    const res = await makeApp(
      new WorkflowError("WORKFLOW_NOT_FOUND", { workflowId: "wf-1" }),
    ).request("/test");

    expect(res.status).toBe(404);
    const json = await res.json();
    expect(json.error).toBe("WORKFLOW_NOT_FOUND");
  });

  it("falls through other WorkflowError codes to the generic 500", async () => {
    const res = await makeApp(
      new WorkflowError("TRANSITION_FORBIDDEN"),
    ).request("/test");

    expect(res.status).toBe(500);
  });

  it("returns a generic 500 for an unrecognized error", async () => {
    const res = await makeApp(new Error("boom")).request("/test");

    expect(res.status).toBe(500);
    const json = await res.json();
    expect(json.error).toBe("INTERNAL_ERROR");
  });

  // Integration contract V3 (migration 0192): a direct or bulk state write that would give a
  // source pair a second open work item.
  it("returns 409 SOURCE_REF_OPEN for the index violation and the engine's error", async () => {
    for (const err of [
      openSourceRefViolation(),
      new WorkflowError("SOURCE_REF_OPEN", { instanceId: "i-1" }),
    ]) {
      const res = await makeApp(err).request("/test");
      expect(res.status).toBe(409);
      const json = (await res.json()) as { error: string; message: string };
      expect(json.error).toBe("SOURCE_REF_OPEN");
      expect(json.message).not.toContain("i-1");
    }
  });

  it("keeps another unique violation a generic 500", async () => {
    const res = await makeApp(
      openSourceRefViolation("some_other_uidx"),
    ).request("/test");
    expect(res.status).toBe(500);
  });
});
