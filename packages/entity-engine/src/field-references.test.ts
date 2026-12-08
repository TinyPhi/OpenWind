import { describe, it, expect } from "vitest";
import {
  conditionNamesField,
  actionsNameField,
  ruleMayApply,
  formulaMentions,
  type RuleScope,
} from "./field-references.js";

const TYPE_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_TYPE_ID = "22222222-2222-4222-8222-222222222222";
const WORKFLOW_ID = "33333333-3333-4333-8333-333333333333";
const OTHER_WORKFLOW_ID = "44444444-4444-4444-8444-444444444444";

const scope: RuleScope = {
  entityTypeId: TYPE_ID,
  entityTypeName: "ticket",
  workflowTypeIds: new Map([
    [WORKFLOW_ID, TYPE_ID],
    [OTHER_WORKFLOW_ID, OTHER_TYPE_ID],
  ]),
};

describe("conditionNamesField", () => {
  it("finds a leaf condition, however deep", () => {
    const tree = {
      op: "and",
      children: [
        { op: "eq", field: "status", value: "open" },
        {
          op: "not",
          child: {
            op: "or",
            children: [{ op: "gt", field: "amount", value: 5 }],
          },
        },
      ],
    };
    expect(conditionNamesField(tree, "amount")).toBe(true);
    expect(conditionNamesField(tree, "status")).toBe(true);
  });

  it("does not match another field, a value, or a missing tree", () => {
    const tree = { op: "eq", field: "status", value: "amount" };
    expect(conditionNamesField(tree, "amount")).toBe(false);
    expect(conditionNamesField(null, "amount")).toBe(false);
    expect(conditionNamesField({ op: "actor_not_creator" }, "amount")).toBe(
      false,
    );
  });
});

describe("ruleMayApply", () => {
  it("applies when unscoped or scoped to this type", () => {
    expect(ruleMayApply(null, scope)).toBe(true);
    expect(ruleMayApply({}, scope)).toBe(true);
    expect(ruleMayApply({ entityTypeId: TYPE_ID.toUpperCase() }, scope)).toBe(
      true,
    );
    expect(ruleMayApply({ entityType: "ticket" }, scope)).toBe(true);
    expect(ruleMayApply({ workflowId: WORKFLOW_ID }, scope)).toBe(true);
  });

  it("does not apply when scoped to a different type or a workflow of a different type", () => {
    expect(ruleMayApply({ entityTypeId: OTHER_TYPE_ID }, scope)).toBe(false);
    expect(ruleMayApply({ entityType: "invoice" }, scope)).toBe(false);
    expect(ruleMayApply({ workflowId: OTHER_WORKFLOW_ID }, scope)).toBe(false);
  });

  it("treats empty scope values and an unknown workflow as unscoped", () => {
    expect(ruleMayApply({ entityTypeId: "", workflowId: "" }, scope)).toBe(
      true,
    );
    expect(
      ruleMayApply(
        { workflowId: "55555555-5555-4555-8555-555555555555" },
        scope,
      ),
    ).toBe(true);
  });
});

describe("actionsNameField", () => {
  it("finds set_field and the webhook field list on a rule that applies", () => {
    const actions = [
      { type: "set_field", config: { field: "amount", value: 1 } },
    ];
    expect(actionsNameField(actions, "amount", TYPE_ID, true)).toBe(
      "action set_field",
    );
    expect(actionsNameField(actions, "amount", TYPE_ID, false)).toBeNull();
    const hook = [
      { type: "webhook", config: { url: "https://x", sendFields: ["amount"] } },
    ];
    expect(actionsNameField(hook, "amount", TYPE_ID, true)).toBe(
      "action webhook field list",
    );
  });

  it("finds create_entity only when it targets this type", () => {
    const actions = [
      {
        type: "create_entity",
        config: { entityTypeId: TYPE_ID, fields: { amount: 1 } },
      },
    ];
    expect(actionsNameField(actions, "amount", TYPE_ID, false)).toBe(
      "action create_entity",
    );
    expect(actionsNameField(actions, "amount", OTHER_TYPE_ID, true)).toBeNull();
  });

  it("finds create_child on the child type and on the parent", () => {
    const sameType = [
      { type: "create_child", config: { fields: { amount: 1 } } },
    ];
    expect(actionsNameField(sameType, "amount", TYPE_ID, true)).toBe(
      "action create_child",
    );
    const otherType = [
      {
        type: "create_child",
        config: { entityTypeId: OTHER_TYPE_ID, fields: { amount: 1 } },
      },
    ];
    expect(actionsNameField(otherType, "amount", TYPE_ID, true)).toBeNull();
    const writeBack = [
      {
        type: "create_child",
        config: { entityTypeId: OTHER_TYPE_ID, writeBackField: "amount" },
      },
    ];
    expect(actionsNameField(writeBack, "amount", TYPE_ID, true)).toBe(
      "action create_child (parent field)",
    );
    const template = [
      {
        type: "create_child",
        config: {
          entityTypeId: OTHER_TYPE_ID,
          descriptionTemplate: "Owes {{amount}}",
        },
      },
    ];
    expect(actionsNameField(template, "amount", TYPE_ID, true)).toBe(
      "action create_child (parent field)",
    );
  });

  it("ignores malformed actions and other fields", () => {
    expect(actionsNameField(null, "amount", TYPE_ID, true)).toBeNull();
    expect(
      actionsNameField(
        [
          null,
          { type: "set_field" },
          { type: "set_field", config: { field: "other" } },
        ],
        "amount",
        TYPE_ID,
        true,
      ),
    ).toBeNull();
  });
});

describe("formulaMentions", () => {
  it("finds the field as fields.name, fields['name'] or a bare name", () => {
    expect(formulaMentions("fields.price * fields.qty", "price")).toBe(true);
    expect(formulaMentions('fields["price"] + 1', "price")).toBe(true);
    expect(formulaMentions("price * qty", "qty")).toBe(true);
  });

  it("does not match a longer or embedded name", () => {
    expect(formulaMentions("fields.unit_price * 2", "price")).toBe(false);
    expect(formulaMentions("fields.price2 * 2", "price")).toBe(false);
    expect(formulaMentions(undefined, "price")).toBe(false);
  });

  it("is safe with regex characters in the name", () => {
    // unescaped, "a+b" would be a pattern that matches "aab"
    expect(formulaMentions("fields.aab", "a+b")).toBe(false);
    expect(formulaMentions("a+b", "a+b")).toBe(true);
  });
});
