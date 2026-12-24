/**
 * Demo-pack file formats (docs/specs/demo-packs.md §I). Every type derives from a schema here.
 * Objects are strict so a typo in a pack is an error with a path, not a silently ignored key.
 */
import { z } from "zod";
import {
  ConfigDescriptionSchema,
  ConfigNameSchema,
  OnCallLabelSchema,
} from "@platform/teams";
import { ScheduleRuleFieldsSchema } from "@platform/scheduler";

export const PACK_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
const KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const OFFSET_PATTERN = /^[+-]\d{1,4}[mhdw]$/;

export const SEVERITIES = ["critical", "high", "medium", "low"] as const;

export const OffsetSchema = z
  .string()
  .regex(
    OFFSET_PATTERN,
    'offset looks like "-14d", "+3d", "-5h", "+30m", "+2w"',
  );

const PickSchema = z.strictObject({ $pick: z.array(z.unknown()).min(1) });
const IntSchema = z.strictObject({
  $int: z.tuple([z.number().int(), z.number().int()]),
});
const BetweenSchema = z.strictObject({
  $between: z.tuple([OffsetSchema, OffsetSchema]),
});

/** A value drawn from the pack's seeded RNG when the plan is expanded. */
export const GeneratorSchema = z.union([PickSchema, IntSchema, BetweenSchema]);
export type Generator = z.infer<typeof GeneratorSchema>;

export const PersonaSchema = z.strictObject({
  id: z.string().regex(KEY_PATTERN),
  label: z.string().min(1).max(120),
  role: z.enum(["admin", "agent", "user"]),
});
export type Persona = z.infer<typeof PersonaSchema>;

export const OutboundActionDeclarationSchema = z.union([
  z.string().min(1),
  z.strictObject({
    type: z.string().min(1),
    target: z.string().min(1),
    description: z.string().min(1).max(500).optional(),
  }),
]);
export type OutboundActionDeclaration = z.infer<
  typeof OutboundActionDeclarationSchema
>;

export function outboundActionLabel(decl: OutboundActionDeclaration): string {
  return typeof decl === "string" ? decl : `${decl.type}:${decl.target}`;
}

export const PackManifestSchema = z.strictObject({
  id: z.string().regex(PACK_ID_PATTERN),
  version: z.number().int().min(1),
  title: z.string().min(1).max(200),
  vertical: z.string().min(1).max(100),
  /** "demo" (default) targets sandboxes only; "solution" targets real tenants (ADR-022 Amendment 2). */
  mode: z.enum(["demo", "solution"]).default("demo"),
  rngSeed: z.number().int().default(1),
  /** Core modules the tenant must already have installed (tenants.config.installed_modules). */
  requiresModules: z.array(z.string().min(1)).default([]),
  /** Required (>=1) in demo mode; must be empty in solution mode (enforced in validate.ts). */
  personas: z.array(PersonaSchema).max(30).default([]),
  /** Declared outbound webhook/connector actions allowed in solution mode. */
  outboundActions: z.array(OutboundActionDeclarationSchema).default([]),
});
export type PackManifest = z.infer<typeof PackManifestSchema>;

const PathChoiceSchema = z.strictObject({
  weight: z.number().positive().default(1),
  /** Target state names after the initial state, in order. [] leaves the record at its initial state. */
  states: z.array(z.string().min(1)),
});

export const EntityPlanSchema = z.strictObject({
  key: z.string().regex(KEY_PATTERN),
  type: z.string().min(1),
  count: z.number().int().min(1).max(500).default(1),
  title: z.union([z.string().min(1).max(500), GeneratorSchema]),
  fields: z.record(z.string(), z.unknown()).default({}),
  /** field name -> an earlier entity key, "@group" (random member of an earlier counted group) or a generator of those. */
  refs: z
    .record(z.string(), z.union([z.string().min(1), GeneratorSchema]))
    .default({}),
  severity: z.union([z.enum(SEVERITIES), GeneratorSchema]).optional(),
  remark: z.string().min(1).max(4000).optional(),
  /** Who raised it ("persona:<id>" or a generator of those); drives the "my requests" view. Unset = system. */
  createdBy: z.union([z.string().min(1), GeneratorSchema]).optional(),
  /** "auto" (spread over non-admin personas), "persona:<id>", or a generator of those. */
  assignee: z.union([z.string().min(1), GeneratorSchema]).default("auto"),
  /** How long ago the record was created. Needs history shifting (spec N14, option D). */
  created: z.union([OffsetSchema, GeneratorSchema]).optional(),
  /** Due date, relative to `created` (or to apply time when `created` is unset). */
  due: z.union([OffsetSchema, GeneratorSchema]).optional(),
  paths: z
    .array(PathChoiceSchema)
    .min(1)
    .default([{ weight: 1, states: [] }]),
});
export type EntityPlan = z.infer<typeof EntityPlanSchema>;

export const TeamPlanSchema = z.strictObject({
  name: ConfigNameSchema,
  description: ConfigDescriptionSchema.optional(),
  members: z.array(z.string().min(1)).max(100).default([]),
});

export const ServicePlanSchema = z.strictObject({
  name: ConfigNameSchema,
  description: ConfigDescriptionSchema.optional(),
  team: z.string().min(1).optional(),
});

export const OnCallPlanSchema = z.strictObject({
  team: z.string().min(1),
  label: OnCallLabelSchema,
  primary: z.string().min(1),
  backup: z.string().min(1).optional(),
  manager: z.string().min(1).optional(),
  starts: OffsetSchema,
  ends: OffsetSchema,
});

export const ScheduleRulePlanSchema = z.strictObject({
  name: ScheduleRuleFieldsSchema.shape.name,
  description: ScheduleRuleFieldsSchema.shape.description,
  cron: z.string().min(1),
  timezone: z.string().min(1).default("UTC"),
  type: z.string().min(1),
  /** Anchors next_fire_at deterministically (R14); unset = the cron's own next fire. */
  firstFire: OffsetSchema.optional(),
  catchUp: z.boolean().default(false),
  template: z.strictObject({
    title: z.string().min(1).max(500),
    description: z.string().max(10000).optional(),
    severity: z.enum(SEVERITIES).optional(),
    due_days: z.number().int().min(0).max(3650),
    remark: z.string().min(1).max(4000),
    assignee: z.string().min(1).optional(),
    team: z.string().min(1).optional(),
    service: z.string().min(1).optional(),
    fields: z.record(z.string(), z.unknown()).optional(),
  }),
});

export const AutomationRulePlanSchema = z.strictObject({
  name: z.string().min(1).max(200),
  enabled: z.boolean().default(true),
  trigger: z.string().min(1),
  triggerConfig: z.record(z.string(), z.unknown()),
  conditions: z.unknown().optional(),
  actions: z.array(z.unknown()).min(1),
  priority: z.number().int().default(0),
});

export const DataPlanSchema = z.strictObject({
  entities: z.array(EntityPlanSchema).default([]),
  teams: z.array(TeamPlanSchema).default([]),
  services: z.array(ServicePlanSchema).default([]),
  onCallSchedules: z.array(OnCallPlanSchema).default([]),
  scheduleRules: z.array(ScheduleRulePlanSchema).default([]),
  automationRules: z.array(AutomationRulePlanSchema).default([]),
});
export type DataPlan = z.infer<typeof DataPlanSchema>;
export type TeamPlan = z.infer<typeof TeamPlanSchema>;
export type ServicePlan = z.infer<typeof ServicePlanSchema>;
export type OnCallPlan = z.infer<typeof OnCallPlanSchema>;
export type ScheduleRulePlan = z.infer<typeof ScheduleRulePlanSchema>;
export type AutomationRulePlan = z.infer<typeof AutomationRulePlanSchema>;

export const VerifyStepSchema = z.strictObject({
  /** Persona whose role the step runs as. */
  as: z.string().min(1),
  transition: z.tuple([z.string().min(1), z.string().min(1)]),
  expect: z.enum(["ok", "forbidden"]),
});

/** The pack's demo path, replayed by `demo:verify` inside a transaction that is rolled back. */
export const VerifySchema = z.strictObject({
  scenario: z.strictObject({
    name: z.string().min(1).max(200),
    type: z.string().min(1),
    raise: z.strictObject({
      title: z.string().min(1).max(500),
      fields: z.record(z.string(), z.unknown()).default({}),
      /** field name -> an existing record of that type with that title. */
      refs: z
        .record(
          z.string(),
          z.strictObject({ type: z.string().min(1), title: z.string().min(1) }),
        )
        .default({}),
      severity: z.enum(SEVERITIES).default("medium"),
    }),
    steps: z.array(VerifyStepSchema).min(1).max(30),
  }),
});
export type Verify = z.infer<typeof VerifySchema>;

export interface PackIssue {
  file: string;
  path: string;
  message: string;
}

export function zodIssues(file: string, err: z.ZodError): PackIssue[] {
  return err.issues.map((i) => ({
    file,
    path: i.path.map(String).join(".") || "(root)",
    message: i.message,
  }));
}
