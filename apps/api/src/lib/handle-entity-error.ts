import type { Context } from "hono";
import type { EntityError, ValidationError } from "@platform/entity-engine";
import type { WorkflowError } from "@platform/workflow-engine";
import { isOpenSourceRefViolation } from "./source-ref-violation.js";
import { logger } from "@platform/logger";

function isValidationError(err: unknown): err is ValidationError {
  return err instanceof Error && err.name === "ValidationError";
}

function isEntityError(err: unknown): err is EntityError {
  return err instanceof Error && err.name === "EntityError";
}

function isWorkflowError(err: unknown): err is WorkflowError {
  return err instanceof Error && err.name === "WorkflowError";
}

function fieldReferencesOf(
  err: EntityError,
): Array<{ name: string; detail: string }> {
  const raw = err.meta?.["references"];
  if (!Array.isArray(raw)) return [];
  // meta is untyped data; each element is checked for the two string keys before it is cast.
  return raw.flatMap((r: unknown) =>
    typeof r === "object" &&
    r !== null &&
    typeof (r as { name?: unknown }).name === "string" &&
    typeof (r as { detail?: unknown }).detail === "string"
      ? [r as { name: string; detail: string }]
      : [],
  );
}

export function handleEntityError(c: Context, err: unknown): Response {
  if (isValidationError(err)) {
    return c.json(
      {
        error: "VALIDATION_ERROR",
        message: "Validation failed",
        fields: err.fields,
      },
      422,
    ) as Response;
  }

  if (isEntityError(err)) {
    switch (err.code) {
      case "ENTITY_TYPE_NOT_FOUND":
      case "ENTITY_NOT_FOUND":
      case "FIELD_NOT_FOUND":
      case "RELATION_NOT_FOUND":
      case "RELATION_TARGET_NOT_FOUND":
        return c.json(
          { error: err.code, message: "Not found" },
          404,
        ) as Response;
      case "ENTITY_TYPE_HAS_INSTANCES":
        return c.json(
          {
            error: err.code,
            message: "Cannot delete: entity type has existing instances",
          },
          409,
        ) as Response;
      case "FIELD_IN_USE": {
        const references = fieldReferencesOf(err);
        // The admin UI shows only the message, so name what to fix in it.
        const shown = references
          .slice(0, 5)
          .map((r) => `${r.name} (${r.detail})`);
        const more =
          references.length > shown.length
            ? `, and ${references.length - shown.length} more`
            : "";
        return c.json(
          {
            error: err.code,
            message: `Cannot delete: still used by ${shown.join(", ")}${more}. Remove it there first.`,
            references,
          },
          409,
        ) as Response;
      }
      case "ENTITY_HAS_ACTIVE_CHILDREN":
        return c.json(
          {
            error: err.code,
            message:
              "Cannot archive: ticket has active children. Pass ?confirm=true to cascade.",
          },
          409,
        ) as Response;
      case "STATE_CHANGE_NOT_ALLOWED":
        return c.json(
          {
            error: err.code,
            message:
              "This workflow's records change step through a transition or the admin state override, not by editing the record",
          },
          409,
        ) as Response;
      case "EXPECTED_REV_REQUIRED":
        return c.json(
          {
            error: err.code,
            message:
              "A write that sets a line-items table must say which revision of it it was read at (expectedRevs).",
            fields: err.meta?.["fields"],
          },
          422,
        ) as Response;
      case "STALE_WRITE":
        return c.json(
          {
            error: err.code,
            message:
              "Someone else changed this table since you read it. Reload to see their changes.",
            field: err.meta?.["field"],
            currentRev: err.meta?.["currentRev"],
          },
          409,
        ) as Response;
      case "FIELD_LIMIT_EXCEEDED":
        return c.json(
          {
            error: err.code,
            message: `Cannot add a field: this entity type already has the maximum of ${String(err.meta?.["limit"] ?? "")} fields. Remove one first.`,
            limit: err.meta?.["limit"],
          },
          409,
        ) as Response;
      case "CHILD_ALREADY_HAS_PARENT":
        return c.json(
          { error: err.code, message: "Ticket already has a parent" },
          409,
        ) as Response;
      case "CHILD_CYCLE_DETECTED":
        return c.json(
          { error: err.code, message: "Re-parenting would create a cycle" },
          422,
        ) as Response;
      case "CHILD_DEPTH_EXCEEDED":
        return c.json(
          {
            error: err.code,
            message: "Re-parenting would exceed the maximum child depth",
          },
          422,
        ) as Response;
      case "CHILDREN_CAP_EXCEEDED":
        return c.json(
          {
            error: err.code,
            message: "Parent has reached the maximum number of children",
          },
          422,
        ) as Response;
      case "CHILDREN_DISABLED":
        return c.json(
          {
            error: err.code,
            message: "Child tickets are disabled for this workflow",
          },
          422,
        ) as Response;
      case "SYSTEM_FIELD_IMMUTABLE":
        return c.json(
          {
            error: err.code,
            message:
              err.meta?.["platformField"] === true
                ? "Platform fields belong to every organisation and cannot be changed or deleted here"
                : "System fields cannot be deleted",
          },
          422,
        ) as Response;
      case "CUSTOM_FIELDS_NOT_ALLOWED":
        return c.json(
          {
            error: err.code,
            message: "Custom fields are not allowed on this type",
          },
          422,
        ) as Response;
      case "RELATION_SELF_LINK":
        return c.json(
          { error: err.code, message: "Cannot link a ticket to itself" },
          422,
        ) as Response;
      case "RELATION_ALREADY_EXISTS":
        return c.json(
          {
            error: err.code,
            message: "A link already exists between these tickets",
          },
          409,
        ) as Response;
      case "SEVERITY_REQUIRED":
        return c.json(
          { error: err.code, message: "Severity is required" },
          422,
        ) as Response;
      case "TAG_NOT_FOUND":
        return c.json(
          { error: err.code, message: "Not found" },
          404,
        ) as Response;
      case "TAG_FORBIDDEN":
        return c.json(
          { error: err.code, message: "Not the tag creator" },
          403,
        ) as Response;
      case "TAG_ALREADY_EXISTS":
        return c.json(
          {
            error: err.code,
            message: "This tag already exists on this ticket",
          },
          409,
        ) as Response;
      default:
        break;
    }
  }

  // The entity's workflow can be deleted between the instance fetch and the
  // getWorkflow() lookup used for the workflow-admin access check (#184) — the
  // record itself still exists, so 404 (not 403, not 500) per the platform's
  // 404-not-403 rule. Other WorkflowError codes fall through to the generic 500
  // below, same as before this case was added.
  if (isWorkflowError(err) && err.code === "WORKFLOW_NOT_FOUND") {
    return c.json({ error: err.code, message: "Not found" }, 404) as Response;
  }

  // A state write (direct write or bulk) that would give a source pair a second open work item in
  // one workflow (integration contract V3); the whole statement was refused, nothing changed.
  if (
    isOpenSourceRefViolation(err) ||
    (isWorkflowError(err) && err.code === "SOURCE_REF_OPEN")
  ) {
    return c.json(
      {
        error: "SOURCE_REF_OPEN",
        message:
          "Another open work item already carries this source reference in this workflow",
      },
      409,
    ) as Response;
  }

  logger.error({ err }, "Unhandled error in entity route");
  return c.json(
    { error: "INTERNAL_ERROR", message: "An unexpected error occurred" },
    500,
  ) as Response;
}
