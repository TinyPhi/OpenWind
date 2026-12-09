import { z } from "zod";
import type { EntityField } from "../types.js";
import { ValidationError, type FieldError } from "../errors.js";

/**
 * Internal engine keys (e.g. __accessUsers, __workflowState) are reserved
 * for platform-internal ACL and state management and must not be written
 * directly by callers.
 */
export function isReservedFieldName(name: string): boolean {
  return (
    name.startsWith("__") || name === "prototype" || name === "constructor"
  );
}

export function validateReservedFieldNames(
  fields: Record<string, unknown> | undefined | null,
): void {
  if (!fields || typeof fields !== "object") return;
  const reservedKeys = Object.keys(fields).filter(isReservedFieldName);
  if (reservedKeys.length > 0) {
    throw new ValidationError(
      reservedKeys.map((key) => ({
        field: key,
        code: "RESERVED_FIELD",
        message: `Field '${key}' is reserved for internal engine use and cannot be set directly`,
      })),
    );
  }
}

export function buildZodSchema(
  fields: EntityField[],
  mode: "create" | "update",
): z.ZodObject<Record<string, z.ZodTypeAny>> {
  const shape: Record<string, z.ZodTypeAny> = {};

  for (const field of fields) {
    if (field.fieldType === "formula" || field.fieldType === "lookup") {
      // Computed fields are never written by clients
      shape[field.name] = z.never().optional();
      continue;
    }

    let fieldSchema = buildFieldSchema(field);

    if (mode === "update" || !field.isRequired) {
      fieldSchema = fieldSchema.optional();
    }

    shape[field.name] = fieldSchema;
  }

  return z.object(shape);
}

// A single-choice field's `config.options` has been seeded in two different
// shapes across modules: the documented `{value,label}[]` form (most
// modules, and what admin-ui's field builder writes), and a plain
// `string[]` form (modules/helpdesk/seed/001_entity_types.sql's priority/
// category fields). Both are real, on-disk, currently-in-use data -- accept
// either rather than only the documented shape, so existing seeded fields
// don't silently lose validation just because of which shape their options
// happen to be stored in.
function extractOptionValues(opts: unknown): string[] {
  if (!Array.isArray(opts)) return [];
  return opts
    .map((o) =>
      typeof o === "string"
        ? o
        : // PR #574 review (VijitP) -- o is `unknown` here (the string branch
          // above is already exhausted), so TS can't infer a `.value` property
          // exists without this assertion; the `.filter` below is what
          // actually rejects anything where it doesn't resolve to a string.
          (o as { value?: unknown }).value,
    )
    .filter((v): v is string => typeof v === "string");
}

function buildFieldSchema(field: EntityField): z.ZodTypeAny {
  const cfg = field.config;

  switch (field.fieldType) {
    case "text": {
      let s = z.string();
      if (typeof cfg["minLength"] === "number") s = s.min(cfg["minLength"]);
      if (typeof cfg["maxLength"] === "number") s = s.max(cfg["maxLength"]);
      if (typeof cfg["pattern"] === "string") {
        // Defensive: pattern is validated by isSafeRegex at save time, but if
        // a malformed pattern somehow reaches here (e.g. pre-existing data) we
        // skip it silently rather than throwing during entity validation.
        try {
          s = s.regex(new RegExp(cfg["pattern"]));
        } catch {
          // Invalid regex stored in config — skip rather than crash validation
        }
      }
      // A protected, required text field (every workflow's title,
      // docs/specs/mandatory-ticket-fields.md R1) holding only whitespace has no value.
      if (field.isSystem && field.isRequired) {
        return s.refine((v) => v.trim().length > 0, {
          message: "Title can't be blank",
        });
      }
      return s;
    }

    case "longtext":
      return z.string();

    case "number": {
      const min = typeof cfg["min"] === "number" ? cfg["min"] : undefined;
      const max = typeof cfg["max"] === "number" ? cfg["max"] : undefined;
      const dp =
        typeof cfg["decimalPlaces"] === "number"
          ? (cfg["decimalPlaces"] as number)
          : undefined;

      let base = z.number();
      if (min !== undefined) base = base.min(min);
      if (max !== undefined) base = base.max(max);

      if (dp !== undefined) {
        return base.refine(
          (v) => (v.toString().split(".")[1] ?? "").length <= dp,
          { message: `Maximum ${dp} decimal places` },
        );
      }
      return base;
    }

    case "currency": {
      const allowed = cfg["allowedCurrencies"];
      const currencySchema =
        Array.isArray(allowed) && allowed.length > 0
          ? z.enum(allowed as [string, ...string[]])
          : z.string().length(3);
      return z.object({
        amount: z.number().nonnegative(),
        currency: currencySchema,
      });
    }

    case "date":
      return z.string().date();

    case "datetime":
      return z.string().datetime({ offset: true });

    case "boolean":
      return z.boolean();

    // "select" is a recognized alias for "enum" (see field-types.ts's own
    // comment) -- same schema, same options handling, just a different name
    // some seed data/UI code uses for a single-choice field.
    case "enum":
    case "select": {
      const values = extractOptionValues(cfg["options"]);
      return values.length > 0
        ? z.enum(values as [string, ...string[]])
        : z.string();
    }

    case "multi_enum": {
      const values = extractOptionValues(cfg["options"]);
      return values.length > 0
        ? z.array(z.enum(values as [string, ...string[]]))
        : z.array(z.string());
    }

    // user_ref values are identity-provider user ids - not guaranteed to be
    // UUID-shaped (unlike entity_ref, which references another entity
    // instance's real Postgres UUID). Zitadel's ids happen to be UUIDs, but
    // treating that as a hard requirement here would reject a perfectly
    // valid user_ref on any org whose IdP hands out a different id format.
    case "user_ref":
      return z.string().min(1);

    case "entity_ref":
      return z.guid();

    // The frontend (file-field-picker.tsx) has only ever submitted plain
    // file-id strings, matching the attachments-binding pattern used
    // elsewhere (POST /entities/:id/attachments with {fileId}) - never the
    // full {key,name,size,mimeType} object this schema used to require.
    case "file":
      return z.string().min(1);

    case "files": {
      const maxCount =
        typeof cfg["maxCount"] === "number" ? cfg["maxCount"] : 20;
      return z.array(z.string().min(1)).max(maxCount);
    }

    // Checked row by row by prepareLineItemsWrite (line-items-wiring.ts), which also enforces
    // "at least one row" for a required field; the schema only lets the value through.
    case "line_items":
      return z.unknown();

    default:
      return z.unknown();
  }
}

/**
 * Callers must parse with `{ reportInput: true }`. zod 4 dropped v3's `received`, so an
 * invalid_type issue's `input` is how a missing field (REQUIRED) is told apart from a value of
 * the wrong type (INVALID_TYPE); without the option `input` is always absent and every wrong
 * type is reported as REQUIRED. Only the fields below are copied out, so the input never
 * reaches a response.
 */
export function transformZodErrors(error: z.ZodError): FieldError[] {
  return error.issues.map((issue) => {
    const meta = buildMeta(issue);
    const base: FieldError = {
      field: issue.path.join(".") || "_root",
      code: mapZodCode(issue),
      message: issue.message,
    };
    if (meta !== undefined) base.meta = meta;
    return base;
  });
}

function mapZodCode(issue: z.core.$ZodIssue): string {
  switch (issue.code) {
    case "invalid_type":
      return issue.input === undefined ? "REQUIRED" : "INVALID_TYPE";
    case "too_small":
      return issue.origin === "string" ? "TOO_SHORT" : "TOO_SMALL";
    case "too_big":
      return issue.origin === "string" ? "TOO_LONG" : "TOO_LARGE";
    case "invalid_value":
      return "INVALID_ENUM";
    case "invalid_format":
      return "INVALID_FORMAT";
    case "custom":
      return "VALIDATION_FAILED";
    default:
      return "INVALID";
  }
}

function buildMeta(
  issue: z.core.$ZodIssue,
): Record<string, unknown> | undefined {
  if (issue.code === "too_big") return { max: issue.maximum };
  if (issue.code === "too_small") return { min: issue.minimum };
  if (issue.code === "invalid_value") return { options: issue.values };
  return undefined;
}
