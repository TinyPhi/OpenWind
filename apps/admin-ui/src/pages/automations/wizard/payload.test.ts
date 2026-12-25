import { describe, it, expect } from "vitest";
import {
  fromApiActions,
  fromApiTrigger,
  stateKeyFor,
  toApiActions,
  toApiRule,
  toApiTrigger,
  withConfigValues,
} from "./payload.js";
import { EMPTY_WIZARD } from "./types.js";
import type { ActionItem } from "./types.js";

// docs/specs/mandatory-ticket-fields.md R7: what a wizard save sends.
describe("toApiRule", () => {
  it("fills a ticket action's blank title and remark from the rule's name", () => {
    const body = toApiRule(
      {
        ...EMPTY_WIZARD,
        name: "  Nightly check ",
        actions: [
          {
            id: "a1",
            type: "create_entity",
            config: {
              entityTypeId: "et-1",
              template: { title: " ", due_days: 3, severity: "high" },
            },
          },
          {
            id: "a2",
            type: "create_child",
            config: { template: { due_days: 1, severity: "low" } },
          },
          { id: "a3", type: "notify", config: { message: "hi" } },
        ],
      },
      "entity.created",
    );

    expect(body).toMatchObject({
      name: "Nightly check",
      triggerType: "entity.created",
      actions: [
        {
          type: "create_entity",
          config: {
            entityTypeId: "et-1",
            template: {
              title: "Nightly check",
              remark: "Created by automation: Nightly check",
              due_days: 3,
              severity: "high",
            },
          },
        },
        {
          type: "create_child",
          config: {
            template: {
              remark: "Created by automation: Nightly check",
              due_days: 1,
              severity: "low",
            },
          },
        },
        { type: "notify", config: { message: "hi" } },
      ],
    });
    // toApiRule returns the loose API body; its actions come from toApiActions.
    const actions = body.actions as Array<{ id?: string; config: unknown }>;
    expect(actions.every((a) => a.id === undefined)).toBe(true);
    expect(
      (actions[1]?.config as { template: Record<string, unknown> }).template,
    ).not.toHaveProperty("title");
  });
});

describe("stateKeyFor", () => {
  it("uses toState for a state-entered trigger, matching the API schema", () => {
    expect(stateKeyFor("workflow.entered_state")).toBe("toState");
  });

  it("uses state for an SLA breach, which the executor reads", () => {
    expect(stateKeyFor("workflow.sla_breached")).toBe("state");
  });
});

describe("withConfigValues", () => {
  it("sets a chosen value", () => {
    expect(withConfigValues({}, { workflowId: "wf-1" })).toEqual({
      workflowId: "wf-1",
    });
  });

  it("removes a key when a placeholder option sends an empty string", () => {
    expect(
      withConfigValues(
        { workflowId: "wf-1", toState: "open" },
        { toState: "" },
      ),
    ).toEqual({ workflowId: "wf-1" });
  });

  it("clears a dependent key while setting its parent", () => {
    expect(
      withConfigValues(
        { entityTypeId: "et-1", field: "status" },
        { entityTypeId: "et-2", field: "" },
      ),
    ).toEqual({ entityTypeId: "et-2" });
  });

  it("does not mutate the original config", () => {
    const config = { toState: "open" };
    withConfigValues(config, { toState: "" });
    expect(config).toEqual({ toState: "open" });
  });
});

const webhook = (headers: unknown): ActionItem => ({
  id: "a-1",
  type: "webhook",
  config: { url: "https://example.com/hook", headers },
});

describe("toApiActions", () => {
  it("drops the local id from every action", () => {
    const [saved] = toApiActions([
      { id: "a-1", type: "set_field", config: { field: "status", value: "x" } },
    ]);
    expect(saved).toEqual({
      type: "set_field",
      config: { field: "status", value: "x" },
    });
  });

  it("saves webhook header rows as a name-to-value record", () => {
    const [saved] = toApiActions([
      webhook([
        { key: "X-Token", value: "abc" },
        { key: " X-Env ", value: "prod" },
      ]),
    ]);
    expect(saved?.config.headers).toEqual({
      "X-Token": "abc",
      "X-Env": "prod",
    });
  });

  it("skips header rows with no name and omits headers when none remain", () => {
    const [saved] = toApiActions([webhook([{ key: " ", value: "orphan" }])]);
    expect(saved?.config).toEqual({ url: "https://example.com/hook" });
  });
});

describe("fromApiActions", () => {
  it("turns a stored header record back into editable rows", () => {
    const [loaded] = fromApiActions(
      [
        {
          type: "webhook",
          config: { url: "https://example.com/hook", headers: { "X-A": "1" } },
        },
      ],
      () => "new-id",
    );
    expect(loaded).toEqual({
      id: "new-id",
      type: "webhook",
      config: {
        url: "https://example.com/hook",
        headers: [{ key: "X-A", value: "1" }],
      },
    });
  });

  it("round-trips webhook headers through save and load", () => {
    const rows = [{ key: "X-A", value: "1" }];
    const saved = toApiActions([webhook(rows)]);
    const [loaded] = fromApiActions(saved, () => "a-1");
    expect(loaded?.config.headers).toEqual(rows);
  });
});

describe("toApiTrigger (#684)", () => {
  it("saves 'State entered' as a transition narrowed by toState", () => {
    expect(
      toApiTrigger("workflow.entered_state", {
        workflowId: "wf-1",
        toState: "approved",
      }),
    ).toEqual({
      triggerType: "workflow.transitioned",
      triggerConfig: { workflowId: "wf-1", toState: "approved" },
    });
  });

  it("saves 'Field changed' as an entity update narrowed by field", () => {
    expect(
      toApiTrigger("field.changed", { entityTypeId: "et-1", field: "status" }),
    ).toEqual({
      triggerType: "entity.updated",
      triggerConfig: { entityTypeId: "et-1", field: "status" },
    });
  });

  it("passes every other choice through unchanged", () => {
    expect(toApiTrigger("entity.created", { entityTypeId: "et-1" })).toEqual({
      triggerType: "entity.created",
      triggerConfig: { entityTypeId: "et-1" },
    });
  });

  it("saves 'Overdue' as the overdue event, scoped to the entity type (#1507)", () => {
    expect(
      toApiTrigger("entity.due_date_overdue", { entityTypeId: "et-1" }),
    ).toEqual({
      triggerType: "entity.due_date_overdue",
      triggerConfig: { entityTypeId: "et-1" },
    });
  });
});

describe("fromApiTrigger (#684)", () => {
  it("opens a stored overdue rule as 'Overdue' (#1507)", () => {
    expect(fromApiTrigger("entity.due_date_overdue", {})).toBe(
      "entity.due_date_overdue",
    );
  });

  it("opens a transition narrowed only by toState as 'State entered'", () => {
    expect(
      fromApiTrigger("workflow.transitioned", { toState: "approved" }),
    ).toBe("workflow.entered_state");
  });

  it("opens a transition with a fromState, or no toState, as 'Transition taken'", () => {
    expect(
      fromApiTrigger("workflow.transitioned", {
        fromState: "open",
        toState: "done",
      }),
    ).toBe("workflow.transitioned");
    expect(fromApiTrigger("workflow.transitioned", {})).toBe(
      "workflow.transitioned",
    );
  });

  it("opens an entity update as 'Field changed'", () => {
    expect(fromApiTrigger("entity.updated", {})).toBe("field.changed");
  });

  it("opens a type the wizard can't offer unselected", () => {
    expect(fromApiTrigger("schedule.cron", { cron: "0 9 * * *" })).toBe("");
    expect(fromApiTrigger("comment.mentioned", {})).toBe("");
  });

  it.each([
    ["workflow.entered_state", { workflowId: "wf-1", toState: "approved" }],
    ["field.changed", { entityTypeId: "et-1", field: "status" }],
    ["workflow.sla_breached", { state: "open" }],
  ] as const)("round-trips %s through save and load", (choice, config) => {
    const saved = toApiTrigger(choice, config);
    expect(fromApiTrigger(saved.triggerType, saved.triggerConfig)).toBe(choice);
  });
});
