/**
 * Contract between a demo pack and the admin routes (#1300, spec demo-packs T27). apps/worker cannot
 * import apps/api, so the two share the schemas that bound a team, service, on-call label and
 * schedule rule. This pins that a plan value the pack loader accepts is exactly a value the route
 * schema accepts, and that it comes out the same (trimmed), over the edges where they used to differ.
 */
import { describe, expect, it } from "vitest";
import { ScheduleRuleFieldsSchema } from "@platform/scheduler";
import {
  OnCallLabelSchema,
  ServiceFieldsSchema,
  TeamFieldsSchema,
} from "@platform/teams";
import { checkedWithRouteSchema, PackApplyError } from "./apply-config.js";
import {
  OnCallPlanSchema,
  ScheduleRulePlanSchema,
  ServicePlanSchema,
  TeamPlanSchema,
} from "./schema.js";

const EDGES = [
  "North",
  "  padded  ",
  "n".repeat(200),
  "n".repeat(201),
  "   ",
  "",
];
const DESCRIPTION_EDGES = [
  undefined,
  " text ",
  "d".repeat(2000),
  "d".repeat(2001),
  "   ",
];

const template = { title: "Round", due_days: 1, remark: "done" };

describe("a pack is accepted exactly where the route is (#1300)", () => {
  it.each(EDGES)("team name %j", (name) => {
    const pack = TeamPlanSchema.safeParse({ name });
    const route = TeamFieldsSchema.safeParse({ name });
    expect(pack.success).toBe(route.success);
    if (pack.success && route.success)
      expect(pack.data.name).toBe(route.data.name);
  });

  it.each(DESCRIPTION_EDGES)(
    "team and service description %j",
    (description) => {
      const route = TeamFieldsSchema.safeParse({ name: "N", description });
      const team = TeamPlanSchema.safeParse({ name: "N", description });
      const service = ServicePlanSchema.safeParse({ name: "N", description });
      const serviceRoute = ServiceFieldsSchema.safeParse({
        name: "N",
        description,
      });
      expect(team.success).toBe(route.success);
      expect(service.success).toBe(serviceRoute.success);
      if (team.success && route.success)
        expect(team.data.description).toBe(route.data.description);
    },
  );

  it.each(EDGES)("service and on-call label %j", (name) => {
    expect(ServicePlanSchema.safeParse({ name }).success).toBe(
      ServiceFieldsSchema.safeParse({ name }).success,
    );
    const label = OnCallPlanSchema.safeParse({
      team: "North",
      label: name,
      primary: "lead",
      starts: "-1d",
      ends: "+1d",
    });
    expect(label.success).toBe(OnCallLabelSchema.safeParse(name).success);
  });

  it.each(EDGES)("schedule rule name %j", (name) => {
    const pack = ScheduleRulePlanSchema.safeParse({
      name,
      cron: "0 8 * * *",
      type: "ticket",
      template,
    });
    const route = ScheduleRuleFieldsSchema.safeParse({
      name,
      cronExpr: "0 8 * * *",
    });
    expect(pack.success).toBe(route.success);
    if (pack.success && route.success)
      expect(pack.data.name).toBe(route.data.name);
  });

  it.each(DESCRIPTION_EDGES)("schedule rule description %j", (description) => {
    const pack = ScheduleRulePlanSchema.safeParse({
      name: "N",
      description,
      cron: "0 8 * * *",
      type: "ticket",
      template,
    });
    const route = ScheduleRuleFieldsSchema.safeParse({
      name: "N",
      description,
      cronExpr: "0 8 * * *",
    });
    expect(pack.success).toBe(route.success);
  });

  it("a rule's timezone and catch-up default the same way", () => {
    const pack = ScheduleRulePlanSchema.parse({
      name: "N",
      cron: "0 8 * * *",
      type: "ticket",
      template,
    });
    const route = ScheduleRuleFieldsSchema.parse({
      name: "N",
      cronExpr: "0 8 * * *",
    });
    expect(pack.timezone).toBe(route.timezone);
    expect(pack.catchUp).toBe(route.catchUp);
  });
});

describe("checkedWithRouteSchema", () => {
  it("returns the trimmed value the route would store", () => {
    expect(
      checkedWithRouteSchema(TeamFieldsSchema, { name: " North " }, "team")
        .name,
    ).toBe("North");
  });

  it("names the thing and the field when the route would refuse it", () => {
    let caught: unknown;
    try {
      checkedWithRouteSchema(
        TeamFieldsSchema,
        { name: "n".repeat(201) },
        'team "x"',
      );
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(PackApplyError);
    expect((caught as PackApplyError).problems[0]).toMatch(/^team "x": name /);
  });
});
