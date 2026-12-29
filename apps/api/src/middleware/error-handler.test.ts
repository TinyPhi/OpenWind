/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi } from "vitest";
import { Hono } from "hono";
import { WorkflowError } from "@platform/workflow-engine";
import { EntityError, ValidationError } from "@platform/entity-engine";
import { EncryptionNotConfiguredError } from "@platform/secrets";
import { handleError } from "./error-handler.js";

// ── Mocks ─────────────────────────────────────────────────────────────────────

vi.mock("@platform/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const { mockCaptureException, mockRlsDenialsAdd } = vi.hoisted(() => ({
  mockCaptureException: vi.fn(),
  mockRlsDenialsAdd: vi.fn(),
}));

vi.mock("@platform/telemetry", () => ({
  captureException: mockCaptureException,
  securityRlsDenialsTotal: { add: mockRlsDenialsAdd },
  getSerializedMetrics: vi.fn(),
  httpRequestDuration: {} as any,
  httpRequestsTotal: {} as any,
}));

// ── Helpers ───────────────────────────────────────────────────────────────────

function makeApp(thrownError: unknown) {
  const app = new Hono();
  app.onError(handleError);

  app.get("/test", () => {
    throw thrownError;
  });
  return app;
}

// ── Tests ─────────────────────────────────────────────────────────────────────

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

describe("errorHandler — WorkflowError mapping", () => {
  it("returns 404 for INSTANCE_NOT_FOUND", async () => {
    const res = await makeApp(new WorkflowError("INSTANCE_NOT_FOUND")).request(
      "/test",
    );
    expect(res.status).toBe(404);
    const json = await res.json();
    expect(json.error).toBe("INSTANCE_NOT_FOUND");
  });

  it("returns 409 for TRANSITION_NOT_AVAILABLE", async () => {
    const res = await makeApp(
      new WorkflowError("TRANSITION_NOT_AVAILABLE"),
    ).request("/test");
    expect(res.status).toBe(409);
  });

  it("returns 403 for TRANSITION_FORBIDDEN", async () => {
    const res = await makeApp(
      new WorkflowError("TRANSITION_FORBIDDEN"),
    ).request("/test");
    expect(res.status).toBe(403);
  });

  it("returns 422 for CONDITION_NOT_MET", async () => {
    const res = await makeApp(new WorkflowError("CONDITION_NOT_MET")).request(
      "/test",
    );
    expect(res.status).toBe(422);
  });

  it("returns 422 for REQUIRED_FIELDS_MISSING", async () => {
    const res = await makeApp(
      new WorkflowError("REQUIRED_FIELDS_MISSING"),
    ).request("/test");
    expect(res.status).toBe(422);
  });
});

describe("errorHandler — WorkflowError TRANSITION_LOCKED", () => {
  it("returns 409 with Retry-After: 5 for TRANSITION_LOCKED", async () => {
    const res = await makeApp(new WorkflowError("TRANSITION_LOCKED")).request(
      "/test",
    );
    expect(res.status).toBe(409);
    expect(res.headers.get("Retry-After")).toBe("5");
    const json = await res.json();
    expect(json.error).toBe("TRANSITION_LOCKED");
  });
});

describe("errorHandler — EncryptionNotConfiguredError (#1764)", () => {
  it("returns 409 with a message an admin can act on, and reports no crash", async () => {
    mockCaptureException.mockClear();
    const res = await makeApp(new EncryptionNotConfiguredError()).request(
      "/test",
    );
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: "ENCRYPTION_NOT_CONFIGURED",
      message:
        "This server is not set up to encrypt credentials, so they cannot be saved or used. Ask the person who runs the server to set up OpenBao.",
    });
    expect(mockCaptureException).not.toHaveBeenCalled();
  });
});

describe("errorHandler — Postgres lock error (55P03) fallback", () => {
  it("returns 409 TRANSITION_CONFLICT when lock_not_available error has code on error", async () => {
    const lockError = Object.assign(new Error("lock_not_available"), {
      code: "55P03",
    });
    const res = await makeApp(lockError).request("/test");
    expect(res.status).toBe(409);
    const json = await res.json();
    expect(json.error).toBe("TRANSITION_CONFLICT");
  });

  it("returns 409 TRANSITION_CONFLICT when lock_not_available code is on error.cause", async () => {
    const cause = { code: "55P03" };
    const lockError = Object.assign(new Error("lock_not_available"), { cause });
    const res = await makeApp(lockError).request("/test");
    expect(res.status).toBe(409);
    const json = await res.json();
    expect(json.error).toBe("TRANSITION_CONFLICT");
  });

  it("does not treat other Postgres errors as lock conflicts", async () => {
    const otherError = Object.assign(new Error("some db error"), {
      code: "23505",
    });
    const res = await makeApp(otherError).request("/test");
    expect(res.status).toBe(500);
  });
});

describe("errorHandler — EntityError mapping", () => {
  it("returns 404 for ENTITY_NOT_FOUND", async () => {
    const res = await makeApp(new EntityError("ENTITY_NOT_FOUND")).request(
      "/test",
    );
    expect(res.status).toBe(404);
  });

  it("returns 422 for FIELD_VALIDATION_FAILED", async () => {
    const res = await makeApp(
      new EntityError("FIELD_VALIDATION_FAILED"),
    ).request("/test");
    expect(res.status).toBe(422);
  });
});

describe("errorHandler — ValidationError", () => {
  it("returns 422 with fields array", async () => {
    const res = await makeApp(
      new ValidationError([
        { field: "name", code: "too_small", message: "Required" },
      ]),
    ).request("/test");
    expect(res.status).toBe(422);
    const json = await res.json();
    expect(json.error).toBe("VALIDATION_ERROR");
    expect(json.fields).toHaveLength(1);
  });
});

describe("errorHandler — unhandled errors", () => {
  it("returns 500 for unknown errors without leaking details and reports to Sentry", async () => {
    mockCaptureException.mockClear();
    const res = await makeApp(new Error("database connection refused")).request(
      "/test",
    );
    expect(res.status).toBe(500);
    const json = await res.json();
    expect(json.error).toBe("INTERNAL_ERROR");
    expect(json.message).not.toContain("database connection refused");
    expect(mockCaptureException).toHaveBeenCalledTimes(1);
    expect(mockCaptureException).toHaveBeenCalledWith(expect.any(Error));
  });

  it("distinguishes Postgres 42501 RLS violations from missing-grant permission_denied errors", async () => {
    mockRlsDenialsAdd.mockClear();

    const grantErr = Object.assign(
      new Error("permission denied for table tickets"),
      { code: "42501" },
    );
    const res1 = await makeApp(grantErr).request("/test");
    expect(res1.status).toBe(500);
    expect(mockRlsDenialsAdd).toHaveBeenCalledWith(1, {
      surface: "api",
      code: "permission_denied",
    });

    const wrappedRlsErr = new Error("Failed query", {
      cause: Object.assign(
        new Error("new row violates row-level security policy"),
        { code: "42501" },
      ),
    });
    const res2 = await makeApp(wrappedRlsErr).request("/test");
    expect(res2.status).toBe(500);
    expect(mockRlsDenialsAdd).toHaveBeenCalledWith(1, {
      surface: "api",
      code: "rls_violation",
    });
  });
});

describe("errorHandler — SOURCE_REF_OPEN (integration contract V3)", () => {
  it("returns 409 for the engine's SOURCE_REF_OPEN", async () => {
    const res = await makeApp(
      new WorkflowError("SOURCE_REF_OPEN", { instanceId: "i-1" }),
    ).request("/test");
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("SOURCE_REF_OPEN");
  });

  it("returns 409 for a raw violation of the open-source-ref index, and does not report it", async () => {
    mockCaptureException.mockClear();
    const res = await makeApp(openSourceRefViolation()).request("/test");
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("SOURCE_REF_OPEN");
    expect(mockCaptureException).not.toHaveBeenCalled();
  });
});
