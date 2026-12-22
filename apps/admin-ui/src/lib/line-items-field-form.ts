import { SENSITIVITY_LEVELS, type Sensitivity } from "@platform/line-items";
import {
  configFromDraft,
  draftFromConfig,
  emptyDraft,
  hasErrors,
  placeServerErrors,
  storedConfigErrors,
  validateDraft,
  type Draft,
  type DraftErrors,
} from "./line-items-builder.js";

/**
 * What the entity-type page keeps for a line-items field while the admin edits it, and the steps between
 * that and the requests (docs/specs/line-items-field.md T8): the draft the builder edits, the table's own
 * sensitivity (the field's `sensitivity`, which every column falls back to), and the errors to show.
 * Pure, so the page only holds state and sends what these return.
 */
export interface LineItemsForm {
  draft: Draft;
  /** The table's own level. A new field starts at "internal", which is what the API defaults to. */
  sensitivity: Sensitivity;
  /** Under the columns they name, and the table's above them. Undefined until there is something to say. */
  errors: DraftErrors | undefined;
}

export const DEFAULT_TABLE_SENSITIVITY: Sensitivity = "internal";

export function emptyLineItemsForm(): LineItemsForm {
  return {
    draft: emptyDraft(),
    sensitivity: DEFAULT_TABLE_SENSITIVITY,
    errors: undefined,
  };
}

/**
 * The form for a stored field: its definition in the builder, with whatever the shared validator finds
 * wrong with the stored value already showing, since the draft repairs some of it without saying so.
 */
export function lineItemsFormFromField(field: {
  config: unknown;
  sensitivity?: string | undefined;
}): LineItemsForm {
  const draft = draftFromConfig(field.config);
  const stored = storedConfigErrors(field.config, draft);
  return {
    draft,
    sensitivity:
      SENSITIVITY_LEVELS.find((level) => level === field.sensitivity) ??
      DEFAULT_TABLE_SENSITIVITY,
    errors: hasErrors(stored) ? stored : undefined,
  };
}

/** The same form with the builder's next draft. Errors are recomputed on the next save, not while typing. */
export function withDraft(form: LineItemsForm, draft: Draft): LineItemsForm {
  return { ...form, draft, errors: undefined };
}

export type LineItemsRequest =
  | { ok: true; config: Record<string, unknown>; sensitivity: Sensitivity }
  | { ok: false; form: LineItemsForm };

/**
 * The `config` and `sensitivity` to send, or the form with the validator's errors on it, in which case
 * nothing is sent. The server validates again; this only spares the round trip and names the column.
 */
export function lineItemsRequest(form: LineItemsForm): LineItemsRequest {
  const errors = validateDraft(form.draft);
  if (hasErrors(errors)) return { ok: false, form: { ...form, errors } };
  return {
    ok: true,
    config: configFromDraft(form.draft),
    sensitivity: form.sensitivity,
  };
}

function fieldsOf(
  error: unknown,
): Array<{ field: string; code?: string; message: string }> {
  if (!(error instanceof Error) || !("fields" in error)) return [];
  const raw = (error as { fields?: unknown }).fields; // the shape fetchWithAuth gives a 422 (lib/api.ts)
  if (!Array.isArray(raw)) return [];
  const found: Array<{ field: string; code?: string; message: string }> = [];
  for (const item of raw as unknown[]) {
    if (typeof item !== "object" || item === null) continue;
    const { field, code, message } = item as Record<string, unknown>;
    if (typeof field !== "string" || typeof message !== "string") continue;
    found.push(
      typeof code === "string" ? { field, code, message } : { field, message },
    );
  }
  return found;
}

/**
 * The form after the server refused a save: each reason that names a column of the definition goes under
 * that column, the rest on the table. A refusal without reasons leaves the form as it was; the caller shows
 * the message it came with.
 */
export function withServerRefusal(
  form: LineItemsForm,
  error: unknown,
): LineItemsForm {
  const fields = fieldsOf(error);
  if (fields.length === 0) return { ...form, errors: undefined };
  const { errors, other } = placeServerErrors(form.draft, fields);
  return { ...form, errors: { ...errors, table: [...errors.table, ...other] } };
}
