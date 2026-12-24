/**
 * Where the line-items rules (`line-items-field.ts`) meet the engine's create, update, get and list
 * paths (ADR-026, issue #1259 slice 2b). The engine calls these at fixed points and the rules stay in
 * one place.
 *
 * Four jobs:
 *   - a write: validate the rows, give new rows ids, store an empty table as absent, check that
 *     `expectedRevs` carries the table's revision, and raise the revision by exactly one;
 *   - what leaves the engine as an event, an outbox payload or an audit snapshot is a summary and a
 *     row-level diff, never the table, and never the reserved revision key;
 *   - a get returns the rows with their computed cells, a list returns only the count and totals;
 *   - the revision key is never part of any read.
 *
 * Nothing here runs for an entity type without a `line_items` field, and a tenant cannot create one until
 * its capability is switched on, so none of it is reachable for a tenant that has not been given it.
 */
import { logger } from "@platform/logger";
import type { EntityField } from "./types.js";
import { ValidationError, type FieldError } from "./errors.js";
import { redactedColumnKeys } from "@platform/line-items";
import {
  REVISION_KEY,
  assertExpectedRevs,
  currentRev,
  lineItemsChange,
  parseLineItemsConfig,
  prepareLineItemsWrite,
  readLineItems,
  summarizeLineItems,
  withBumpedRevs,
  type LineItemsConfig,
} from "./line-items-field.js";

/**
 * The field type exists in the engine, but a tenant cannot define one until platform staff switch it on for
 * that tenant (`tenant_settings.line_items_enabled`, read by `isLineItemsEnabledForTenant` when a field is
 * created). They do so only once every surface that reads a record's fields shapes it (partner API,
 * exports, search, dashboards): see `apps/api/src/lib/line-items-read-sites.architecture.test.ts`, which
 * fails while any such site is unreviewed.
 */

export function lineItemFields(
  allFields: readonly EntityField[],
): EntityField[] {
  return allFields.filter((f) => f.fieldType === "line_items");
}

const REDACTED_CELL = "[REDACTED]";

/** The stored definition, or null (and a log line) if it is no longer valid: a read must not throw on it. */
function configOf(field: EntityField): LineItemsConfig | null {
  try {
    return parseLineItemsConfig(field.config);
  } catch (err) {
    logger.error(
      { fieldId: field.id, entityTypeId: field.entityTypeId },
      err instanceof ValidationError
        ? "Line-items field has an invalid stored definition"
        : "Line-items field definition could not be read",
    );
    return null;
  }
}

function requiredError(name: string): ValidationError {
  return new ValidationError([
    {
      field: name,
      code: "REQUIRED",
      message: "At least one row is required.",
    },
  ]);
}

export type PreparedLineItemWrite = {
  /** The record's fields with each submitted table replaced by the rows to store (or null). */
  fields: Record<string, unknown>;
  /** The tables this write sets: each needs its revision raised. */
  written: string[];
  /** What changed in each, for the audit entry. */
  changes: Map<string, ReturnType<typeof lineItemsChange>>;
};

/**
 * A create: every line-items field present in `fields` is validated and stored; a required one that
 * is absent or empty is refused. A new record has no revision to match, so none is asked for; each
 * table written starts at revision 1.
 */
export function prepareLineItemsOnCreate(
  allFields: readonly EntityField[],
  fields: Record<string, unknown>,
): PreparedLineItemWrite {
  const out: Record<string, unknown> = { ...fields };
  const written: string[] = [];
  const changes = new Map<string, ReturnType<typeof lineItemsChange>>();
  for (const field of lineItemFields(allFields)) {
    const submitted = fields[field.name];
    if (submitted === undefined) {
      if (field.isRequired) throw requiredError(field.name);
      continue;
    }
    // Parsed only for a table that is written: one bad stored definition must not fail the creation
    // of records that do not use it.
    const config = parseLineItemsConfig(field.config);
    const rows = prepareLineItemsWrite(field.name, config, null, submitted);
    if (rows === null && field.isRequired) throw requiredError(field.name);
    out[field.name] = rows;
    written.push(field.name);
    changes.set(
      field.name,
      lineItemsChange(config, null, rows, field.sensitivity),
    );
  }
  return { fields: withBumpedRevs(out, written), written, changes };
}

/**
 * An update: only a table named in `input` is touched. Each needs the revision it was read at
 * (`expectedRevs`): a missing one is EXPECTED_REV_REQUIRED (422), a stale one STALE_WRITE (409); the
 * caller holds the record's row lock, so the check and the write cannot interleave with another.
 * A write that names no table needs no revision and cannot conflict.
 */
export function prepareLineItemsOnUpdate(
  allFields: readonly EntityField[],
  existingFields: Record<string, unknown>,
  input: Record<string, unknown>,
  expectedRevs: unknown,
): PreparedLineItemWrite {
  const touched = lineItemFields(allFields).filter(
    (f) => input[f.name] !== undefined,
  );
  assertExpectedRevs(
    touched.map((f) => f.name),
    expectedRevs,
    existingFields,
  );
  const out: Record<string, unknown> = { ...input };
  const written: string[] = [];
  const changes = new Map<string, ReturnType<typeof lineItemsChange>>();
  for (const field of touched) {
    const config = parseLineItemsConfig(field.config);
    const rows = prepareLineItemsWrite(
      field.name,
      config,
      existingFields[field.name],
      input[field.name],
    );
    if (rows === null && field.isRequired) throw requiredError(field.name);
    out[field.name] = rows;
    written.push(field.name);
    changes.set(
      field.name,
      lineItemsChange(
        config,
        existingFields[field.name],
        rows,
        field.sensitivity,
      ),
    );
  }
  return { fields: out, written, changes };
}

/** Applies the revision bump to the merged fields of an update. */
export function bumpWrittenRevisions(
  merged: Record<string, unknown>,
  written: readonly string[],
): Record<string, unknown> {
  return withBumpedRevs(merged, written);
}

/**
 * The record's fields as an event, an outbox payload or an audit snapshot may carry them: each table
 * becomes `{ rev, rowCount, totals }` (with `diff` when `against` is the state before), and the
 * reserved revision key is dropped. Rows never leave the engine this way (spec R15).
 */
export function lineItemsSummaryView(
  allFields: readonly EntityField[],
  fields: Record<string, unknown>,
  against?: Record<string, unknown> | null,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const tables = new Map(lineItemFields(allFields).map((f) => [f.name, f]));
  for (const [key, value] of Object.entries(fields)) {
    if (key === REVISION_KEY) continue;
    const field = tables.get(key);
    if (field === undefined) {
      out[key] = value;
      continue;
    }
    const config = configOf(field);
    const rev = currentRev(fields, key);
    if (config === null) {
      out[key] = { rev, rowCount: 0, totals: {} };
      continue;
    }
    const summary = summarizeLineItems(config, value, rev);
    out[key] =
      against === undefined
        ? summary
        : {
            ...summary,
            diff: lineItemsChange(
              config,
              against?.[key],
              value,
              field.sensitivity,
            ).diff,
          };
  }
  return out;
}

/** The before and after snapshots for the audit hook: summaries on both sides, the diff on the after side. */
export function lineItemsAuditSnapshots(
  allFields: readonly EntityField[],
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
): {
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
} {
  return {
    before: before === null ? null : lineItemsSummaryView(allFields, before),
    after:
      after === null
        ? null
        : lineItemsSummaryView(allFields, after, before ?? {}),
  };
}

/** What a read returns for the record's fields: `get` carries the rows, `list` only the count and totals. */
export function shapeLineItemsForRead(
  allFields: readonly EntityField[],
  fields: Record<string, unknown>,
  mode: "get" | "list",
): Record<string, unknown> {
  const tables = lineItemFields(allFields);
  if (tables.length === 0 && !(REVISION_KEY in fields)) return fields;
  const byName = new Map(tables.map((f) => [f.name, f]));
  const shape = (field: EntityField, value: unknown): unknown => {
    const config = configOf(field);
    const rev = currentRev(fields, field.name);
    if (config === null) return { rev, rows: [], rowCount: 0, totals: {} };
    return mode === "get"
      ? readLineItems(config, value, rev)
      : summarizeLineItems(config, value, rev);
  };
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (key === REVISION_KEY) continue;
    const field = byName.get(key);
    out[key] = field === undefined ? value : shape(field, value);
  }
  // A table that has never been written has no key: report it as empty at revision 0, so a client
  // can send that revision with its first write.
  for (const field of tables) {
    if (!(field.name in out)) out[field.name] = shape(field, undefined);
  }
  return out;
}

/**
 * What a third party is allowed to see of a record's tables (spec R4, ADR-026 Amendment 1). It takes the
 * fields a get already shaped (`{ rev, rows, rowCount, totals }` per table) and replaces, in every row,
 * the cell of each redacted column with "[REDACTED]". The cell keys, the row ids, `rowCount` and `totals`
 * stay, as in the audit diff. A table tagged `pii` or `financial` has every column redacted, so a reader
 * still sees its shape and not its content.
 *
 * It fails closed. A table whose stored definition cannot be read, or whose value is not the rows a get
 * returns, is replaced as a whole: `redactedColumnKeys` gives an empty set for input that is not a
 * definition, which would otherwise mean "redact nothing". A cell under a key the definition does not
 * name (a row written around the API) is redacted too, so only the row id and the named, unredacted
 * columns are ever passed on.
 */
export function redactLineItemsForThirdParty(
  allFields: readonly EntityField[],
  fields: Record<string, unknown>,
): Record<string, unknown> {
  const tables = lineItemFields(allFields);
  if (tables.length === 0) return fields;
  const out: Record<string, unknown> = { ...fields };
  for (const field of tables) {
    if (!(field.name in out)) continue;
    const config = configOf(field);
    if (config === null) {
      out[field.name] = REDACTED_CELL;
      continue;
    }
    const redacted = redactedColumnKeys(config, field.sensitivity);
    // A cell is shown only if it is the row id or a column the definition names that is not redacted: a
    // stored key outside the definition (a row written around the API) is redacted, never passed on.
    const visible = new Set<string>(["id"]);
    for (const column of config.columns) {
      if (!redacted.has(column.key)) visible.add(column.key);
    }
    out[field.name] = redactTableCells(out[field.name], visible);
  }
  return out;
}

function redactTableCells(
  value: unknown,
  visible: ReadonlySet<string>,
): unknown {
  if (typeof value === "string" && value === REDACTED_CELL) return value;
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return REDACTED_CELL;
  }
  const table = value as Record<string, unknown>;
  const rows = table["rows"];
  if (!Array.isArray(rows)) return REDACTED_CELL;
  const redacted: unknown[] = [];
  for (const row of rows) {
    if (typeof row !== "object" || row === null || Array.isArray(row)) {
      return REDACTED_CELL;
    }
    const cells: Record<string, unknown> = {};
    // narrowed above to a non-null, non-array object; the compiler widens `unknown` to `any` after `isArray`
    for (const [key, cell] of Object.entries(row as Record<string, unknown>)) {
      cells[key] = visible.has(key) ? cell : REDACTED_CELL;
    }
    redacted.push(cells);
  }
  return { ...table, rows: redacted };
}

/**
 * Bulk create and bulk update write many records at once, without a per-record row lock or revision,
 * so they do not write line-items tables: a payload that names one is refused, per record, with a
 * message that says why. A bulk create of a type whose table is required is refused too, since the
 * table cannot be supplied (it would otherwise skip "at least one row").
 */
export function bulkLineItemErrors(
  allFields: readonly EntityField[],
  fields: Record<string, unknown> | undefined,
  mode: "create" | "update",
): FieldError[] {
  const errors: FieldError[] = [];
  for (const field of lineItemFields(allFields)) {
    if (fields?.[field.name] !== undefined) {
      errors.push({
        field: field.name,
        code: "NOT_SUPPORTED_IN_BULK",
        message:
          "A line-items table cannot be written here (a bulk operation or a child record): create or edit the record on its own.",
      });
    } else if (mode === "create" && field.isRequired) {
      errors.push({
        field: field.name,
        code: "NOT_SUPPORTED_IN_BULK",
        message:
          "This type has a required line-items table, which a bulk create cannot supply: create the records one at a time.",
      });
    }
  }
  return errors;
}
