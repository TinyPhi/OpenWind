import {
  AGGREGATES,
  COLUMN_TYPES,
  MAX_COLUMNS,
  MAX_KEY_LENGTH,
  RESERVED_KEYS,
  SENSITIVITY_LEVELS,
  isNumeric,
  shown,
  validateConfig,
  type Aggregate,
  type ColumnType,
  type ConfigError,
  type Sensitivity,
} from "@platform/line-items";

/**
 * The editable draft behind the line-items field builder (docs/specs/line-items-field.md R1, R16, R17).
 *
 * The builder edits a draft, not the stored definition: every input is text, so a half-typed number or
 * an empty label is representable, and a column has a client-only identity that survives a rename or a
 * move. `configFromDraft` turns the draft back into the plain object the server stores, and
 * `validateDraft` runs the same `validateConfig` the server runs, so the builder shows the server's
 * own errors, on the column each one names, before anything is sent.
 *
 * A column that exists in the stored definition is `saved`: its key and type never change (R16), and it
 * is retired, not removed. All of it is pure, so nothing here knows about React or the network.
 *
 * A compute expression and a total name the columns they mean by identity, not by key text. The key is
 * only what the column is called right now, and the user types it one character at a time through other
 * columns' keys, through `round` and through text that is not a key at all; if a reference followed the
 * text, those keystrokes would repoint other columns' formulas and totals. So a reference is stored as a
 * token for the column's `uid`, `computeText` shows the expression with the current keys, `setCompute`
 * reads typed keys back into tokens, and `configFromDraft` writes the keys out.
 */

export interface DraftColumn {
  /** Client-only identity: the React key and the thing a move or a rename keeps. Never sent. */
  uid: string;
  key: string;
  /** True once the user has typed the key, so a later label edit stops overwriting it. */
  keyEdited: boolean;
  /** The column is in the stored definition: key and type are locked, and it cannot be removed. */
  saved: boolean;
  label: string;
  type: ColumnType;
  required: boolean;
  /** An enum column's options, one per entry. */
  options: string[];
  min: string;
  max: string;
  /** The stored bound was a JSON string, so it is saved as one: an unedited save changes nothing. */
  minAsText: boolean;
  maxAsText: boolean;
  decimals: string;
  /** The expression with each column it names as a token (`ref`): read it with `computeText`, set it with `setCompute`. */
  compute: string;
  /** The stored expression exactly as it was, so spaces around it are not rewritten by an unedited save. */
  storedCompute: string | undefined;
  retired: boolean;
  /** Undefined means "same as the table". */
  sensitivity: Sensitivity | undefined;
}

export interface DraftTotal {
  /** A token for the column (`ref(uid)`); text only for a stored total naming no column, so the validator can name it. */
  column: string;
  aggregate: Aggregate;
  label: string;
}

export interface Draft {
  columns: DraftColumn[];
  totals: DraftTotal[];
  /** The stored definition had a `totals` property, so an unedited save keeps it even when it is empty. */
  totalsStored: boolean;
  maxRows: string;
}

const KEY_PATTERN = /^[a-z][a-z0-9_]*$/;

let nextUid = 0;
function uid(): string {
  return `col-${nextUid++}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// ── Keys ─────────────────────────────────────────────────────────────────────

/**
 * A column key from a label: lower-case Latin letters, digits and underscores, starting with a letter.
 * Accents are folded (`Prix unitaire é` → `prix_unitaire_e`). A label with nothing usable in it (all
 * Devanagari, say) gives `column`, and the caller makes it unique, so any label yields a valid key.
 */
export function baseKeyFromLabel(label: string): string {
  const folded = label
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  let key = folded.replace(/^[0-9_]+/, "");
  if (key === "") key = folded === "" ? "column" : `c_${folded}`;
  key = key.slice(0, MAX_KEY_LENGTH).replace(/_+$/, "");
  return RESERVED_KEYS.has(key) ? `${key}_col` : key;
}

/** `baseKeyFromLabel`, made unique among `taken` by a numeric suffix that still fits the key limit. */
export function uniqueKey(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const suffix = `_${n}`;
    const candidate = `${base.slice(0, MAX_KEY_LENGTH - suffix.length)}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
}

function takenKeys(draft: Draft, exceptUid?: string): Set<string> {
  return new Set(
    draft.columns.filter((c) => c.uid !== exceptUid).map((c) => c.key),
  );
}

// ── References ───────────────────────────────────────────────────────────────

const REF_OPEN = "\uE000";
const REF_CLOSE = "\uE001";
const REF_TOKEN = /\uE000([^\uE001]*)\uE001/g;
const WORD = /[\p{L}\p{N}_]+/gu;

/** The token that stands for a column in an expression or a total. */
export function ref(uidOf: string): string {
  return `${REF_OPEN}${uidOf}${REF_CLOSE}`;
}

/** The column a token stands for, when the text is exactly one token. */
export function refTarget(token: string): string | undefined {
  const match = /^\uE000([^\uE001]*)\uE001$/.exec(token);
  return match?.[1];
}

function referable(key: string): boolean {
  return (
    KEY_PATTERN.test(key) &&
    key.length <= MAX_KEY_LENGTH &&
    !RESERVED_KEYS.has(key)
  );
}

/** Key text to column, for the keys that can be referred to: valid, not reserved, and on one column only. */
function referableKeys(draft: Draft): Map<string, string> {
  const found = new Map<string, string>();
  const twice = new Set<string>();
  for (const c of draft.columns) {
    if (!referable(c.key)) continue;
    if (found.has(c.key)) twice.add(c.key);
    else found.set(c.key, c.uid);
  }
  for (const key of twice) found.delete(key);
  return found;
}

/** Typed text to tokens: every whole word that is exactly one column's key becomes that column. */
function tokenize(draft: Draft, input: string): string {
  const byKey = referableKeys(draft);
  return input.replace(/[\uE000\uE001]/g, "").replace(WORD, (word) => {
    const target = byKey.get(word);
    return target === undefined ? word : ref(target);
  });
}

/** Tokens back to the keys the columns have now. A token for a column that is gone gives nothing. */
function resolveRefs(draft: Draft, input: string): string {
  return input.replace(REF_TOKEN, (_all, target: string) => {
    return draft.columns.find((c) => c.uid === target)?.key ?? "";
  });
}

// ── Building a draft ─────────────────────────────────────────────────────────

export function blankColumn(draft: Draft): DraftColumn {
  return {
    uid: uid(),
    key: uniqueKey("column", takenKeys(draft)),
    keyEdited: false,
    saved: false,
    label: "",
    type: "text",
    required: false,
    options: [],
    min: "",
    max: "",
    minAsText: false,
    maxAsText: false,
    decimals: "",
    compute: "",
    storedCompute: undefined,
    retired: false,
    sensitivity: undefined,
  };
}

/** A new field starts with one empty column: a definition needs at least one. */
export function emptyDraft(): Draft {
  const empty: Draft = {
    columns: [],
    totals: [],
    totalsStored: false,
    maxRows: "",
  };
  return { ...empty, columns: [blankColumn(empty)] };
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function numberText(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return typeof value === "string" ? value : "";
}

/**
 * The draft of a stored definition. Every column is `saved`. It never throws: a value of the wrong
 * shape reads as empty, so a damaged definition opens as something the admin can fix.
 */
export function draftFromConfig(config: unknown): Draft {
  const source = isRecord(config) ? config : {};
  const rawColumns = Array.isArray(source["columns"]) ? source["columns"] : [];
  const columns: DraftColumn[] = [];
  for (const raw of rawColumns) {
    if (!isRecord(raw)) continue;
    const type = COLUMN_TYPES.find((t) => t === raw["type"]) ?? "text";
    const options = Array.isArray(raw["options"])
      ? raw["options"].filter((o): o is string => typeof o === "string")
      : [];
    columns.push({
      uid: uid(),
      key: text(raw["key"]),
      keyEdited: true,
      saved: true,
      label: text(raw["label"]),
      type,
      required: raw["required"] === true,
      options,
      min: numberText(raw["min"]),
      max: numberText(raw["max"]),
      minAsText: typeof raw["min"] === "string",
      maxAsText: typeof raw["max"] === "string",
      decimals: numberText(raw["decimals"]),
      compute: text(raw["compute"]),
      storedCompute: undefined,
      retired: raw["retired"] === true,
      sensitivity: SENSITIVITY_LEVELS.find((l) => l === raw["sensitivity"]),
    });
  }
  const named: Draft = {
    columns,
    totals: [],
    totalsStored: "totals" in source,
    maxRows: numberText(source["maxRows"]),
  };
  const byKey = referableKeys(named);
  const rawTotals = Array.isArray(source["totals"]) ? source["totals"] : [];
  const totals: DraftTotal[] = [];
  for (const raw of rawTotals) {
    if (!isRecord(raw)) continue;
    const column = text(raw["column"]);
    const target = byKey.get(column);
    totals.push({
      column: target === undefined ? column : ref(target),
      aggregate: AGGREGATES.find((a) => a === raw["aggregate"]) ?? "sum",
      label: text(raw["label"]),
    });
  }
  return {
    ...named,
    columns: columns.map((c) =>
      c.compute === ""
        ? c
        : {
            ...c,
            storedCompute: c.compute,
            compute: tokenize(named, c.compute),
          },
    ),
    totals,
  };
}

// ── Back to a definition ─────────────────────────────────────────────────────

/**
 * A decimal typed as text: a JSON number when it reads back the same, else the exact text. A bound
 * that was stored as text stays text, so saving a definition nobody edited does not rewrite it.
 */
function bound(value: string, asText: boolean): number | string {
  const trimmed = value.trim();
  const n = Number(trimmed);
  return !asText && Number.isFinite(n) && String(n) === trimmed ? n : trimmed;
}

function wholeNumber(value: string): number | string {
  const trimmed = value.trim();
  const n = Number(trimmed);
  return /^-?\d+$/.test(trimmed) && Number.isSafeInteger(n) ? n : trimmed;
}

/**
 * The definition a draft stands for, as a plain object. An empty input leaves its property out. A
 * value that is not a number where one is needed is passed on as the text typed, so `validateConfig`
 * names it instead of the builder guessing.
 */
export function configFromDraft(draft: Draft): Record<string, unknown> {
  const columns = draft.columns.map((c) => {
    const out: Record<string, unknown> = {
      key: c.key,
      label: c.label,
      type: c.type,
    };
    if (c.required) out["required"] = true;
    if (c.type === "enum") out["options"] = [...c.options];
    if (c.min.trim() !== "") out["min"] = bound(c.min, c.minAsText);
    if (c.max.trim() !== "") out["max"] = bound(c.max, c.maxAsText);
    if (c.decimals.trim() !== "") out["decimals"] = wholeNumber(c.decimals);
    const compute = resolveRefs(draft, c.compute).trim();
    if (compute !== "") {
      out["compute"] =
        c.storedCompute?.trim() === compute ? c.storedCompute : compute;
    }
    if (c.retired) out["retired"] = true;
    if (c.sensitivity !== undefined) out["sensitivity"] = c.sensitivity;
    return out;
  });
  const totals = draft.totals.map((t) => {
    const out: Record<string, unknown> = {
      column: resolveRefs(draft, t.column),
      aggregate: t.aggregate,
    };
    if (t.label.trim() !== "") out["label"] = t.label;
    return out;
  });
  const config: Record<string, unknown> = { columns };
  if (totals.length > 0 || draft.totalsStored) config["totals"] = totals;
  if (draft.maxRows.trim() !== "")
    config["maxRows"] = wholeNumber(draft.maxRows);
  return config;
}

// ── Editing ──────────────────────────────────────────────────────────────────

function replaceColumn(
  draft: Draft,
  uidOf: string,
  change: (c: DraftColumn) => DraftColumn,
): Draft {
  return {
    ...draft,
    columns: draft.columns.map((c) => (c.uid === uidOf ? change(c) : c)),
  };
}

export function addColumn(draft: Draft): Draft {
  if (draft.columns.length >= MAX_COLUMNS) return draft;
  return { ...draft, columns: [...draft.columns, blankColumn(draft)] };
}

/** Removes a column that is not in the stored definition; a saved one is retired instead. */
export function removeColumn(draft: Draft, uidOf: string): Draft {
  const column = draft.columns.find((c) => c.uid === uidOf);
  if (column === undefined || column.saved) return draft;
  // An expression that named the column keeps the key it had, so the validator names it. If another
  // column has that key now, the key is marked so the expression is refused, not silently repointed.
  const shared = draft.columns.some(
    (c) => c.uid !== uidOf && c.key === column.key,
  );
  const baked = shared ? `${column.key}?` : column.key;
  return {
    ...draft,
    columns: draft.columns
      .filter((c) => c.uid !== uidOf)
      .map((c) =>
        c.compute === ""
          ? c
          : { ...c, compute: c.compute.split(ref(uidOf)).join(baked) },
      ),
    totals: draft.totals.filter((t) => t.column !== ref(uidOf)),
  };
}

export function setRetired(
  draft: Draft,
  uidOf: string,
  retired: boolean,
): Draft {
  const column = draft.columns.find((c) => c.uid === uidOf);
  if (!column?.saved) return draft;
  return {
    ...replaceColumn(draft, uidOf, (c) => ({ ...c, retired })),
    // a retired column cannot be totalled: the total goes with it, and returns by hand
    totals: retired
      ? draft.totals.filter((t) => t.column !== ref(uidOf))
      : draft.totals,
  };
}

export function moveColumn(
  draft: Draft,
  uidOf: string,
  direction: -1 | 1,
): Draft {
  const from = draft.columns.findIndex((c) => c.uid === uidOf);
  const to = from + direction;
  if (from < 0 || to < 0 || to >= draft.columns.length) return draft;
  const columns = [...draft.columns];
  const [moved] = columns.splice(from, 1);
  if (moved === undefined) return draft;
  columns.splice(to, 0, moved);
  return { ...draft, columns };
}

/**
 * Sets a column's label. A new column whose key the user has not typed gets its key from the label;
 * expressions and totals that name the column follow it, because they hold the column, not the key.
 * A saved column keeps its key whatever the label says.
 */
export function setLabel(draft: Draft, uidOf: string, label: string): Draft {
  const column = draft.columns.find((c) => c.uid === uidOf);
  if (column === undefined) return draft;
  if (column.saved || column.keyEdited) {
    return replaceColumn(draft, uidOf, (c) => ({ ...c, label }));
  }
  const key = uniqueKey(baseKeyFromLabel(label), takenKeys(draft, uidOf));
  return replaceColumn(draft, uidOf, (c) => ({ ...c, label, key }));
}

/**
 * Sets the key of a column that is not saved. The text is taken as typed, whatever it is on the way to
 * the key the user wants; `validateDraft` judges it. No other column's expression or total changes.
 */
export function setKey(draft: Draft, uidOf: string, key: string): Draft {
  const column = draft.columns.find((c) => c.uid === uidOf);
  if (column === undefined || column.saved) return draft;
  return replaceColumn(draft, uidOf, (c) => ({ ...c, key, keyEdited: true }));
}

/** Sets the type of a column that is not saved, and drops what the new type cannot carry. */
export function setType(draft: Draft, uidOf: string, type: ColumnType): Draft {
  const column = draft.columns.find((c) => c.uid === uidOf);
  if (column === undefined || column.saved || column.type === type) {
    return draft;
  }
  const numeric = isNumeric(type);
  return replaceColumn(draft, uidOf, (c) => ({
    ...c,
    type,
    options: type === "enum" ? c.options : [],
    min: numeric ? c.min : "",
    max: numeric ? c.max : "",
    decimals: numeric ? c.decimals : "",
    compute: numeric ? c.compute : "",
  }));
}

/** Any other property of a column. Key and type have their own setters because they are locked once saved. */
export function setColumn(
  draft: Draft,
  uidOf: string,
  change: Partial<
    Pick<
      DraftColumn,
      "required" | "options" | "min" | "max" | "decimals" | "sensitivity"
    >
  >,
): Draft {
  return replaceColumn(draft, uidOf, (c) => ({ ...c, ...change }));
}

/** A column's expression as text, each column it names shown by its key now. */
export function computeText(draft: Draft, uidOf: string): string {
  const column = draft.columns.find((c) => c.uid === uidOf);
  return column === undefined ? "" : resolveRefs(draft, column.compute);
}

/** Sets a column's expression from typed text: each whole word that is exactly one column's key becomes that column. */
export function setCompute(draft: Draft, uidOf: string, input: string): Draft {
  return replaceColumn(draft, uidOf, (c) => ({
    ...c,
    compute: tokenize(draft, input),
  }));
}

export function addTotal(draft: Draft): Draft {
  const used = new Set(draft.totals.map((t) => t.column));
  const free = (c: DraftColumn): boolean => !c.retired && !used.has(ref(c.uid));
  const candidate =
    draft.columns.find((c) => free(c) && isNumeric(c.type)) ??
    draft.columns.find(free);
  if (candidate === undefined) return draft;
  return {
    ...draft,
    totals: [
      ...draft.totals,
      {
        column: ref(candidate.uid),
        aggregate: isNumeric(candidate.type) ? "sum" : "count",
        label: "",
      },
    ],
  };
}

export function setTotal(
  draft: Draft,
  index: number,
  change: Partial<DraftTotal>,
): Draft {
  return {
    ...draft,
    totals: draft.totals.map((t, i) => (i === index ? { ...t, ...change } : t)),
  };
}

export function removeTotal(draft: Draft, index: number): Draft {
  return { ...draft, totals: draft.totals.filter((_, i) => i !== index) };
}

export function setMaxRows(draft: Draft, maxRows: string): Draft {
  return { ...draft, maxRows };
}

// ── Errors ───────────────────────────────────────────────────────────────────

export interface DraftError {
  code: string;
  message: string;
}

/** Errors by place: one list per column, in the draft's order, and the rest on the table. */
export interface DraftErrors {
  columns: DraftError[][];
  table: DraftError[];
}

function emptyErrors(draft: Draft): DraftErrors {
  return { columns: draft.columns.map(() => []), table: [] };
}

function attach(
  draft: Draft,
  errors: DraftErrors,
  column: string | undefined,
  error: DraftError,
): void {
  if (column !== undefined) {
    let found = false;
    for (let i = 0; i < draft.columns.length; i++) {
      const key = draft.columns[i]?.key;
      // the validator names a key over the limit by its cut-off form (`shown`)
      if (key !== undefined && (key === column || shown(key) === column)) {
        errors.columns[i]?.push(error);
        found = true;
      }
    }
    if (found) return;
  }
  errors.table.push(error);
}

/** Runs the shared validator over the draft and puts each error on the column it names. */
export function validateDraft(draft: Draft): DraftErrors {
  const errors = emptyErrors(draft);
  const result = validateConfig(configFromDraft(draft));
  if (result.ok) return errors;
  for (const e of result.errors as ConfigError[]) {
    attach(draft, errors, e.column, { code: e.code, message: e.message });
  }
  return errors;
}

/**
 * What is wrong with a stored definition as it stands, for the builder to show on opening it. A
 * draft repairs what it cannot hold (an unknown sensitivity becomes "same as the table", an unknown type
 * becomes text), so only the stored value can say that a column meant to be restricted no longer is.
 */
export function storedConfigErrors(config: unknown, draft: Draft): DraftErrors {
  const errors = emptyErrors(draft);
  const result = validateConfig(config);
  if (result.ok) return errors;
  for (const e of result.errors as ConfigError[]) {
    attach(draft, errors, e.column, { code: e.code, message: e.message });
  }
  return errors;
}

export function hasErrors(errors: DraftErrors): boolean {
  return errors.table.length > 0 || errors.columns.some((c) => c.length > 0);
}

/**
 * The errors a save was refused with (a 422's `fields`), placed like `validateDraft`'s. A field named
 * `config.columns.<key>` belongs to that column, `config` to the table; anything else is returned
 * separately for the caller to show where it belongs.
 */
export function placeServerErrors(
  draft: Draft,
  fields: ReadonlyArray<{ field: string; code?: string; message: string }>,
): { errors: DraftErrors; other: DraftError[] } {
  const errors = emptyErrors(draft);
  const other: DraftError[] = [];
  const prefix = "config.columns.";
  for (const f of fields) {
    const error = { code: f.code ?? "", message: f.message };
    if (f.field.startsWith(prefix)) {
      attach(draft, errors, f.field.slice(prefix.length), error);
    } else if (f.field === "config") {
      errors.table.push(error);
    } else {
      other.push(error);
    }
  }
  return { errors, other };
}
