import { describe, it, expect } from "vitest";
import {
  addColumn,
  configFromDraft,
  setLabel,
  type Draft,
} from "./line-items-builder.js";
import {
  DEFAULT_TABLE_SENSITIVITY,
  emptyLineItemsForm,
  lineItemsFormFromField,
  lineItemsRequest,
  withDraft,
  withServerRefusal,
} from "./line-items-field-form.js";

const STORED = {
  columns: [
    { key: "qty", label: "Qty", type: "number" },
    {
      key: "price",
      label: "Price",
      type: "currency",
      sensitivity: "financial",
    },
  ],
  totals: [{ column: "qty", aggregate: "sum" }],
};

function labelled(draft: Draft, label: string): Draft {
  const column = draft.columns[0];
  if (column === undefined) throw new Error("no column");
  return setLabel(draft, column.uid, label);
}

function refusal(
  fields: Array<{ field: string; code?: string; message: string }> | undefined,
): Error {
  return Object.assign(new Error("Validation failed"), { fields });
}

describe("a new line-items field's form", () => {
  it("starts with one empty column and the table at internal, like the API default", () => {
    const form = emptyLineItemsForm();
    expect(form.draft.columns).toHaveLength(1);
    expect(form.sensitivity).toBe("internal");
    expect(form.sensitivity).toBe(DEFAULT_TABLE_SENSITIVITY);
    expect(form.errors).toBeUndefined();
  });
});

describe("a stored line-items field's form", () => {
  it("opens the stored definition and the field's own level, with nothing to flag", () => {
    const form = lineItemsFormFromField({
      config: STORED,
      sensitivity: "pii",
    });
    expect(form.sensitivity).toBe("pii");
    expect(form.draft.columns.every((c) => c.saved)).toBe(true);
    expect(configFromDraft(form.draft)).toEqual(STORED);
    expect(form.errors).toBeUndefined();
  });

  it("falls back to internal for a level it does not know", () => {
    expect(
      lineItemsFormFromField({ config: STORED, sensitivity: "secret" })
        .sensitivity,
    ).toBe("internal");
    expect(lineItemsFormFromField({ config: STORED }).sensitivity).toBe(
      "internal",
    );
  });

  it("shows what is wrong with the stored value, because the draft repairs it in silence", () => {
    const form = lineItemsFormFromField({
      config: {
        columns: [
          { key: "a", label: "A", type: "text", sensitivity: "secret" },
        ],
      },
      sensitivity: "internal",
    });
    expect(form.errors?.columns[0]?.map((e) => e.code)).toEqual([
      "BAD_SENSITIVITY",
    ]);
  });

  it("opens something that is not a definition without throwing", () => {
    for (const odd of [null, undefined, 5, "x", [], {}]) {
      expect(() => lineItemsFormFromField({ config: odd })).not.toThrow();
    }
  });
});

describe("the request", () => {
  it("is the definition and the table's level, for a draft the validator accepts", () => {
    let form = emptyLineItemsForm();
    form = withDraft(
      { ...form, sensitivity: "financial" },
      labelled(form.draft, "Qty"),
    );
    const request = lineItemsRequest(form);
    expect(request).toEqual({
      ok: true,
      config: { columns: [{ key: "qty", label: "Qty", type: "text" }] },
      sensitivity: "financial",
    });
  });

  it("is the form with the errors on it, and no request, for a draft it refuses", () => {
    const form = emptyLineItemsForm(); // one column with no label
    const request = lineItemsRequest(form);
    expect(request.ok).toBe(false);
    if (request.ok) return;
    expect(request.form.errors?.columns[0]?.map((e) => e.code)).toContain(
      "BAD_LABEL",
    );
    expect(request.form.draft).toBe(form.draft);
  });

  it("refuses a draft whose added columns are not labelled yet", () => {
    let draft = emptyLineItemsForm().draft;
    draft = labelled(draft, "A");
    for (let i = 0; i < 11; i++) draft = addColumn(draft);
    const request = lineItemsRequest({ ...emptyLineItemsForm(), draft });
    expect(request.ok).toBe(false); // the 11 added columns have no label
  });
});

describe("editing clears what was said before", () => {
  it("drops the errors when the draft changes, so none is shown against a column that has moved on", () => {
    const refused = lineItemsRequest(emptyLineItemsForm());
    if (refused.ok) throw new Error("expected a refusal");
    expect(refused.form.errors).toBeDefined();
    const next = withDraft(refused.form, labelled(refused.form.draft, "Qty"));
    expect(next.errors).toBeUndefined();
    expect(next.sensitivity).toBe(refused.form.sensitivity);
  });
});

describe("a server refusal", () => {
  const form = lineItemsFormFromField({
    config: STORED,
    sensitivity: "internal",
  });

  it("goes under the column it names, and the rest on the table", () => {
    const next = withServerRefusal(
      form,
      refusal([
        {
          field: "config.columns.qty",
          code: "COLUMN_TYPE_CHANGED",
          message: "type",
        },
        { field: "config", code: "BAD_COLUMNS", message: "table" },
        { field: "sensitivity", message: "level" },
      ]),
    );
    expect(next.errors?.columns[0]).toEqual([
      { code: "COLUMN_TYPE_CHANGED", message: "type" },
    ]);
    expect(next.errors?.columns[1]).toEqual([]);
    expect(next.errors?.table.map((e) => e.message)).toEqual([
      "table",
      "level",
    ]);
  });

  it("leaves the form without errors when the refusal has no reasons", () => {
    for (const error of [
      new Error("Forbidden"),
      refusal(undefined),
      refusal([]),
      "not an error",
      null,
    ]) {
      expect(withServerRefusal(form, error).errors).toBeUndefined();
    }
  });

  it("ignores reasons of the wrong shape", () => {
    const odd = Object.assign(new Error("x"), {
      fields: [
        null,
        3,
        { field: 1, message: "m" },
        { field: "config", message: 5 },
        { field: "config", message: "ok" },
      ],
    });
    expect(
      withServerRefusal(form, odd).errors?.table.map((e) => e.message),
    ).toEqual(["ok"]);
  });
});
