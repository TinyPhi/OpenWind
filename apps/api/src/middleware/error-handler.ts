import { ZodError } from "zod";
import { HTTPException } from "hono/http-exception";
import type { Context } from "hono";
import type { WorkflowError } from "@platform/workflow-engine";
import type { EntityError, ValidationError } from "@platform/entity-engine";
import { isEncryptionNotConfiguredError } from "@platform/secrets";
import type { DataRegisterError } from "../services/outbound-data-register/service.js";
import type { EventSubscriptionError } from "../services/event-subscriptions/service.js";
import { isOpenSourceRefViolation } from "../lib/source-ref-violation.js";
import { logger } from "@platform/logger";
import { captureException, securityRlsDenialsTotal } from "@platform/telemetry";

// Postgres error code 55P03 = lock_not_available (raised by FOR UPDATE NOWAIT)
function isLockNotAvailableError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  // postgres-js attaches `.code` directly on the error object at runtime;
  // TypeScript types Error as lacking `code`, so the assertion is required.
  // The second branch handles Drizzle's wrapping pattern where the pg error
  // is nested in `.cause` (same runtime origin; Error.cause is typed unknown).
  const code =
    (err as { code?: unknown }).code ??
    (err as { cause?: { code?: unknown } }).cause?.code;
  return code === "55P03";
}

// Name-based guards avoid instanceof module-identity issues across ESM boundaries.
// Each class sets this.name explicitly in its constructor.
function isWorkflowError(err: unknown): err is WorkflowError {
  return err instanceof Error && err.name === "WorkflowError";
}

function isEntityError(err: unknown): err is EntityError {
  return err instanceof Error && err.name === "EntityError";
}

function isValidationError(err: unknown): err is ValidationError {
  return err instanceof Error && err.name === "ValidationError";
}

function isDataRegisterError(err: unknown): err is DataRegisterError {
  return err instanceof Error && err.name === "DataRegisterError";
}

function isEventSubscriptionError(err: unknown): err is EventSubscriptionError {
  return err instanceof Error && err.name === "EventSubscriptionError";
}

const EVENT_SUBSCRIPTION_STATUS: Record<string, number> = {
  SUBSCRIPTION_URL_BLOCKED: 422,
  EVENT_TYPE_UNKNOWN: 422,
  CONTRACT_VERSION_UNSUPPORTED: 422,
  WORKFLOW_NOT_FOUND: 422,
  REGISTERED_SERVICE_NOT_FOUND: 422,
  SUBSCRIPTION_LIMIT_REACHED: 409,
  SUBSCRIPTION_DISABLED_BY_ADMIN: 403,
  SUBSCRIPTION_APPROVAL_STALE: 409,
  SUBSCRIPTION_PENDING_APPROVAL: 409,
  SUBSCRIPTION_NOT_FOUND: 404,
  TEST_RATE_LIMITED: 429,
};

const DATA_REGISTER_STATUS: Record<string, number> = {
  REGISTER_CONFLICT: 409,
  ENTRY_NOT_FOUND: 404,
  NOTICE_NOT_FOUND: 404,
  INVALID_CATEGORY: 422,
  ENTRY_NOT_ACTIVE: 409,
};

const WORKFLOW_STATUS: Record<string, number> = {
  INSTANCE_NOT_FOUND: 404,
  TRANSITION_NOT_AVAILABLE: 409,
  TRANSITION_FORBIDDEN: 403,
  TRANSITION_LOCKED: 409,
  CONDITION_NOT_MET: 422,
  REQUIRED_FIELDS_MISSING: 422,
  SLA_TIMER_FAILED: 500,
  WORKFLOW_NOT_FOUND: 404,
  WORKFLOW_STATE_NOT_FOUND: 404,
  WORKFLOW_TRANSITION_NOT_FOUND: 404,
  WORKFLOW_HAS_ACTIVE_INSTANCES: 409,
  WORKFLOW_STATE_IN_USE: 409,
  ENTITY_TYPE_ALREADY_GOVERNED: 409,
  SOURCE_REF_OPEN: 409,
  SERVICE_PERMITTED_TERMINAL: 422,
  SERVICE_PERMITTED_DECIDING: 422,
};

const WORKFLOW_MESSAGES: Record<string, string> = {
  INSTANCE_NOT_FOUND: "Entity instance not found",
  TRANSITION_NOT_AVAILABLE:
    "The requested transition is not available from the current state",
  TRANSITION_FORBIDDEN: "You do not have permission to perform this transition",
  TRANSITION_LOCKED:
    "Another transition is in progress — retry after 5 seconds",
  CONDITION_NOT_MET: "Transition conditions were not met",
  REQUIRED_FIELDS_MISSING: "Required fields are missing for this transition",
  SLA_TIMER_FAILED: "An unexpected error occurred while scheduling the SLA",
  WORKFLOW_NOT_FOUND: "Workflow not found",
  WORKFLOW_STATE_NOT_FOUND: "Workflow state not found",
  WORKFLOW_TRANSITION_NOT_FOUND: "Workflow transition not found",
  WORKFLOW_HAS_ACTIVE_INSTANCES:
    "Cannot delete a workflow that has active instances",
  WORKFLOW_STATE_IN_USE:
    "Cannot delete a state that is referenced by existing transitions or instances",
  ENTITY_TYPE_ALREADY_GOVERNED:
    "This entity type already has a workflow — a second workflow cannot be created for the same entity type",
  SOURCE_REF_OPEN:
    "Another open work item already carries this source reference in this workflow",
  SERVICE_PERMITTED_TERMINAL:
    "A transition into a final step cannot be marked as one a service may make",
  SERVICE_PERMITTED_DECIDING:
    "A deciding transition cannot be marked as one a service may make",
};

const ENTITY_STATUS: Record<string, number> = {
  ENTITY_TYPE_NOT_FOUND: 404,
  ENTITY_NOT_FOUND: 404,
  FIELD_VALIDATION_FAILED: 422,
  CUSTOM_FIELDS_NOT_ALLOWED: 403,
  FIELD_NAME_CONFLICT: 409,
  RELATION_TARGET_NOT_FOUND: 422,
  FORMULA_EVALUATION_FAILED: 422,
};

const ENTITY_MESSAGES: Record<string, string> = {
  ENTITY_TYPE_NOT_FOUND: "Entity type not found",
  ENTITY_NOT_FOUND: "Entity not found",
  FIELD_VALIDATION_FAILED: "One or more field values are invalid",
  CUSTOM_FIELDS_NOT_ALLOWED:
    "Custom fields are not allowed for this entity type",
  FIELD_NAME_CONFLICT: "A field with this name already exists",
  RELATION_TARGET_NOT_FOUND: "The referenced entity does not exist",
  FORMULA_EVALUATION_FAILED: "A formula field could not be evaluated",
};

type StatusCode = 403 | 404 | 409 | 422 | 500;

function toStatus(map: Record<string, number>, code: string): StatusCode {
  return (map[code] ?? 500) as StatusCode;
}

function hasPgCode(err: unknown): err is { code: string; message?: unknown } {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    typeof err.code === "string"
  );
}

function extractPgError(
  err: unknown,
): { code: string; message: string } | undefined {
  if (hasPgCode(err)) {
    return {
      code: err.code,
      message:
        err instanceof Error
          ? err.message
          : typeof err.message === "string"
            ? err.message
            : "",
    };
  }
  if (err instanceof Error && hasPgCode(err.cause)) {
    return {
      code: err.cause.code,
      message:
        err.cause instanceof Error
          ? err.cause.message
          : typeof err.cause.message === "string"
            ? err.cause.message
            : "",
    };
  }
  return undefined;
}

/**
 * handleError — Hono onError handler.
 *
 * Register as: app.onError(handleError)
 *
 * Hono v4 routes route-handler errors directly to onError, not through
 * middleware next() chains. Using onError is the correct v4 API.
 */
export function handleError(err: unknown, c: Context): Response {
  const requestId = c.get("requestId") as string | undefined;

  if (isLockNotAvailableError(err)) {
    return c.json(
      {
        error: "TRANSITION_CONFLICT",
        message: "Another transition is in progress for this entity",
      },
      409,
    );
  }

  if (isValidationError(err)) {
    return c.json(
      {
        error: "VALIDATION_ERROR",
        message: "Validation failed",
        fields: err.fields,
      },
      422,
    );
  }

  if (isWorkflowError(err)) {
    const message =
      WORKFLOW_MESSAGES[err.code] ?? `Workflow error: ${err.code}`;
    // TRANSITION_LOCKED needs a Retry-After header in addition to the JSON body.
    if (err.code === "TRANSITION_LOCKED") {
      return new Response(JSON.stringify({ error: err.code, message }), {
        status: 409,
        headers: { "Content-Type": "application/json", "Retry-After": "5" },
      });
    }
    return c.json(
      { error: err.code, message },
      toStatus(WORKFLOW_STATUS, err.code),
    );
  }

  if (isEntityError(err)) {
    const message = ENTITY_MESSAGES[err.code] ?? `Entity error: ${err.code}`;
    return c.json(
      { error: err.code, message },
      toStatus(ENTITY_STATUS, err.code),
    );
  }

  if (isDataRegisterError(err)) {
    return c.json(
      { error: err.code, message: err.message },
      toStatus(DATA_REGISTER_STATUS, err.code),
    );
  }

  if (isEncryptionNotConfiguredError(err)) {
    logger.warn(
      { requestId, path: c.req.path, method: c.req.method, code: err.code },
      "Refused: SECRETS_PROVIDER=none cannot encrypt or decrypt credentials",
    );
    return c.json(
      {
        error: err.code,
        message:
          "This server is not set up to encrypt credentials, so they cannot be saved or used. Ask the person who runs the server to set up OpenBao.",
      },
      409,
    );
  }

  if (isEventSubscriptionError(err)) {
    const status = (EVENT_SUBSCRIPTION_STATUS[err.code] ?? 500) as
      | 403
      | 404
      | 409
      | 422
      | 429
      | 500;
    return c.json(
      {
        error: err.code,
        message: err.message,
        ...(err.details ? { details: err.details } : {}),
      },
      status,
    );
  }

  if (err instanceof ZodError) {
    return c.json(
      {
        error: "VALIDATION_ERROR",
        message: "Request validation failed",
        fields: err.issues.map((e) => ({
          field: e.path.join("."),
          code: e.code,
          message: e.message,
        })),
      },
      422,
    );
  }

  if (err instanceof HTTPException) {
    return c.json({ error: "HTTP_ERROR", message: err.message }, err.status);
  }

  if (isOpenSourceRefViolation(err)) {
    return c.json(
      {
        error: "SOURCE_REF_OPEN",
        message: WORKFLOW_MESSAGES["SOURCE_REF_OPEN"],
      },
      409,
    );
  }

  const pgErr = extractPgError(err);

  if (pgErr?.code === "42501") {
    const isRlsViolation = pgErr.message
      .toLowerCase()
      .includes("row-level security");
    const denialCode = isRlsViolation ? "rls_violation" : "permission_denied";
    securityRlsDenialsTotal.add(1, { surface: "api", code: denialCode });
    logger.warn(
      { requestId, path: c.req.path, method: c.req.method, denialCode },
      isRlsViolation
        ? "RLS policy denial (42501) detected"
        : "Postgres permission denied (42501) detected",
    );
  }

  captureException(err);

  logger.error(
    {
      requestId,
      error: err instanceof Error ? err.message : String(err),
      stack: err instanceof Error ? err.stack : undefined,
      // Drizzle/postgres-js wrap the real Postgres error (code, detail,
      // routine) in .cause — without it, every DB failure logs only the
      // generic "Failed query: ..." wrapper text, losing the one field
      // (code) that actually says what went wrong. Real incident: this gap
      // turned a 5-minute RLS/GUC diagnosis into a much longer one.
      cause:
        err instanceof Error && err.cause instanceof Error
          ? {
              message: err.cause.message,
              // postgres-js sets cause.code at runtime; Error.cause is typed
              // unknown so the assertion is necessary but safe: if code is not
              // present the value is simply undefined and the field is omitted.
              code: (err.cause as { code?: unknown }).code,
            }
          : undefined,
    },
    "Unhandled error",
  );

  return c.json(
    { error: "INTERNAL_ERROR", message: "An unexpected error occurred" },
    500,
  );
}
