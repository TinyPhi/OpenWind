/**
 * Pure cross-reference checks on a loaded pack (docs/specs/demo-packs.md R1). Checks that need the
 * database (entity types, fields and states exist) run in apply's preflight instead, against the
 * pack's own config SQL.
 */
import { validateCronExpr, isValidTimezone } from "@platform/scheduler";
import { offsetMs } from "./offsets.js";
import type {
  DataPlan,
  OutboundActionDeclaration,
  PackIssue,
  PackManifest,
} from "./schema.js";

const FILE = "data";

function issue(path: string, message: string): PackIssue {
  return { file: FILE, path, message };
}

function isOutboundActionType(type: string | undefined): boolean {
  if (!type) return false;
  const normalized = type.toLowerCase();
  return (
    normalized === "webhook" ||
    normalized === "connector" ||
    normalized.startsWith("connector.") ||
    normalized.startsWith("connector_") ||
    normalized.startsWith("connector-") ||
    normalized === "http" ||
    normalized.startsWith("http.") ||
    normalized.startsWith("http_") ||
    normalized.startsWith("http-") ||
    normalized === "slack" ||
    normalized === "email" ||
    normalized === "notify" ||
    normalized === "sms" ||
    normalized === "whatsapp" ||
    normalized === "dispatch_severity_notification"
  );
}

const OUTBOUND_TARGET_KEYS = [
  "url",
  "target",
  "connector",
  "endpoint",
  "webhookUrl",
] as const;

function extractOutboundTarget(action: unknown): string | undefined {
  if (typeof action !== "object" || action === null) return undefined;
  const top = action as Record<string, unknown>;
  for (const key of OUTBOUND_TARGET_KEYS) {
    if (typeof top[key] === "string" && top[key].length > 0) return top[key];
  }
  const config = top["config"];
  if (typeof config !== "object" || config === null) return undefined;
  const c = config as Record<string, unknown>;
  for (const key of OUTBOUND_TARGET_KEYS) {
    if (typeof c[key] === "string" && c[key].length > 0) return c[key];
  }
  return undefined;
}

function isOutboundDeclared(
  type: string,
  target: string | undefined,
  declared: readonly OutboundActionDeclaration[],
): boolean {
  return declared.some((entry) => {
    if (typeof entry === "string") {
      if (entry === "*") return false;
      return (
        entry === target ||
        entry === type ||
        entry === `${type}:${target ?? ""}`
      );
    }
    if (entry.type !== type) return false;
    if (entry.target === "*") return false;
    return target !== undefined && entry.target === target;
  });
}

export function validateDataPlan(
  manifest: PackManifest,
  plan: DataPlan,
): PackIssue[] {
  const issues: PackIssue[] = [];
  const isSolution = manifest.mode === "solution";
  if (!isSolution && manifest.personas.length === 0) {
    issues.push({
      file: "pack.json",
      path: "personas",
      message: "demo packs must declare at least 1 persona",
    });
  }
  if (isSolution) {
    if (manifest.personas.length > 0) {
      issues.push({
        file: "pack.json",
        path: "personas",
        message: "solution packs must not declare personas",
      });
    }
    if (plan.entities.length > 0) {
      issues.push(
        issue("entities", "solution packs must not include entity records"),
      );
    }
    if (plan.teams.length > 0) {
      issues.push(issue("teams", "solution packs must not include teams"));
    }
    if (plan.services.length > 0) {
      issues.push(
        issue("services", "solution packs must not include services"),
      );
    }
    if (plan.onCallSchedules.length > 0) {
      issues.push(
        issue(
          "onCallSchedules",
          "solution packs must not include on-call schedules",
        ),
      );
    }
    manifest.outboundActions.forEach((entry, i) => {
      const target = typeof entry === "string" ? entry : entry.target;
      if (target === "*") {
        issues.push({
          file: "pack.json",
          path: `outboundActions.${i}`,
          message:
            'wildcard "*" is not allowed in outboundActions — declare explicit targets',
        });
      }
    });
  }
  const personaIds = new Set<string>();
  const personaRole = new Map<string, string>();
  manifest.personas.forEach((p, i) => {
    if (personaIds.has(p.id)) {
      issues.push({
        file: "pack.json",
        path: `personas.${i}.id`,
        message: `duplicate persona id "${p.id}"`,
      });
    }
    personaIds.add(p.id);
    personaRole.set(p.id, p.role);
  });

  const checkPersona = (path: string, id: string): void => {
    if (!personaIds.has(id)) {
      issues.push(issue(path, `unknown persona "${id}"`));
    }
  };
  // The API refuses team members and on-call people who lack an on-call role (oncall-people.ts),
  // so a pack that names a plain "user" persona there would pass here and fail in the real product.
  const checkOnCallRole = (path: string, id: string): void => {
    const role = personaRole.get(id);
    if (role !== undefined && role !== "admin" && role !== "agent") {
      issues.push(
        issue(
          path,
          `persona "${id}" has role "${role}"; team and on-call people need admin or agent`,
        ),
      );
    }
  };
  const checkAssignee = (path: string, spec: string): void => {
    if (spec === "auto") return;
    if (spec.startsWith("persona:")) {
      checkPersona(path, spec.slice("persona:".length));
      return;
    }
    issues.push(
      issue(path, `assignee must be "auto" or "persona:<id>", got "${spec}"`),
    );
  };

  // Entities: unique keys (counted groups also reserve "<key>-<n>"), refs point backwards.
  const reserved = new Set<string>();
  const groups = new Set<string>();
  plan.entities.forEach((e, i) => {
    const base = `entities.${i}`;
    const memberKeys =
      e.count === 1
        ? [e.key]
        : Array.from({ length: e.count }, (_, n) => `${e.key}-${n + 1}`);
    for (const k of memberKeys) {
      if (reserved.has(k)) {
        issues.push(issue(`${base}.key`, `duplicate entity key "${k}"`));
      }
    }

    for (const [field, spec] of Object.entries(e.refs)) {
      if (typeof spec !== "string") continue; // generators are drawn at expansion time
      if (spec.includes("{n}")) continue; // resolved per member at expansion time
      if (spec.startsWith("@")) {
        if (!groups.has(spec.slice(1))) {
          issues.push(
            issue(
              `${base}.refs.${field}`,
              `"${spec}" does not name an earlier entity group`,
            ),
          );
        }
      } else if (!reserved.has(spec)) {
        issues.push(
          issue(
            `${base}.refs.${field}`,
            `"${spec}" is not an entity key defined earlier in the plan`,
          ),
        );
      }
    }

    if (typeof e.assignee === "string") {
      checkAssignee(`${base}.assignee`, e.assignee);
    }
    if (typeof e.createdBy === "string") {
      if (e.createdBy.startsWith("persona:")) {
        checkPersona(`${base}.createdBy`, e.createdBy.slice("persona:".length));
      } else {
        issues.push(
          issue(
            `${base}.createdBy`,
            `createdBy must be "persona:<id>", got "${e.createdBy}"`,
          ),
        );
      }
    }
    if (
      typeof e.title === "string" &&
      e.count > 1 &&
      !e.title.includes("{n}")
    ) {
      // Not an error: generators may vary it. A fixed title repeated is almost always a mistake.
      issues.push(
        issue(
          `${base}.title`,
          `count is ${e.count} but the title has no {n} and is not a generator — every record gets the same title`,
        ),
      );
    }
    for (const k of memberKeys) reserved.add(k);
    groups.add(e.key);
  });

  // Teams / services / on-call / rules.
  const teamNames = new Set<string>();
  const memberOf = new Map<string, string>();
  plan.teams.forEach((t, i) => {
    if (teamNames.has(t.name)) {
      issues.push(issue(`teams.${i}.name`, `duplicate team "${t.name}"`));
    }
    teamNames.add(t.name);
    t.members.forEach((m, j) => {
      const path = `teams.${i}.members.${j}`;
      checkPersona(path, m);
      checkOnCallRole(path, m);
      const other = memberOf.get(m);
      if (other !== undefined) {
        issues.push(
          issue(
            path,
            `persona "${m}" is already on team "${other}" — a person belongs to one team at a time`,
          ),
        );
      }
      memberOf.set(m, t.name);
    });
  });
  const serviceNames = new Set<string>();
  plan.services.forEach((s, i) => {
    if (serviceNames.has(s.name)) {
      issues.push(issue(`services.${i}.name`, `duplicate service "${s.name}"`));
    }
    serviceNames.add(s.name);
    if (s.team !== undefined && !teamNames.has(s.team)) {
      issues.push(issue(`services.${i}.team`, `unknown team "${s.team}"`));
    }
  });
  plan.onCallSchedules.forEach((o, i) => {
    const base = `onCallSchedules.${i}`;
    if (!teamNames.has(o.team)) {
      issues.push(issue(`${base}.team`, `unknown team "${o.team}"`));
    }
    for (const [slot, id] of [
      ["primary", o.primary],
      ["backup", o.backup],
      ["manager", o.manager],
    ] as const) {
      if (id === undefined) continue;
      checkPersona(`${base}.${slot}`, id);
      checkOnCallRole(`${base}.${slot}`, id);
    }
  });
  const ruleNames = new Set<string>();
  plan.scheduleRules.forEach((r, i) => {
    const base = `scheduleRules.${i}`;
    if (ruleNames.has(r.name)) {
      issues.push(issue(`${base}.name`, `duplicate schedule rule "${r.name}"`));
    }
    ruleNames.add(r.name);
    try {
      validateCronExpr(r.cron);
    } catch (err) {
      issues.push(
        issue(
          `${base}.cron`,
          err instanceof Error ? err.message : "invalid cron expression",
        ),
      );
    }
    if (!isValidTimezone(r.timezone)) {
      issues.push(
        issue(`${base}.timezone`, `"${r.timezone}" is not an IANA timezone`),
      );
    }
    if (isSolution && r.firstFire !== undefined && offsetMs(r.firstFire) < 0) {
      issues.push(
        issue(
          `${base}.firstFire`,
          `solution pack schedule rules cannot use a past firstFire ("${r.firstFire}")`,
        ),
      );
    }
    const t = r.template;
    if (isSolution) {
      if (t.assignee !== undefined) {
        issues.push(
          issue(
            `${base}.template.assignee`,
            "solution pack schedule rules must not specify template.assignee (no personas in solution mode)",
          ),
        );
      }
      if (t.team !== undefined) {
        issues.push(
          issue(
            `${base}.template.team`,
            "solution pack schedule rules must not specify template.team (no teams in solution mode)",
          ),
        );
      }
      if (t.service !== undefined) {
        issues.push(
          issue(
            `${base}.template.service`,
            "solution pack schedule rules must not specify template.service (no services in solution mode)",
          ),
        );
      }
    } else {
      if ((t.assignee === undefined) === (t.team === undefined)) {
        issues.push(
          issue(`${base}.template`, "set exactly one of assignee or team"),
        );
      }
      if (t.assignee !== undefined)
        checkPersona(`${base}.template.assignee`, t.assignee);
      if (t.team !== undefined && !teamNames.has(t.team)) {
        issues.push(issue(`${base}.template.team`, `unknown team "${t.team}"`));
      }
      if (t.service !== undefined && !serviceNames.has(t.service)) {
        issues.push(
          issue(`${base}.template.service`, `unknown service "${t.service}"`),
        );
      }
    }
  });
  const automationNames = new Set<string>();
  plan.automationRules.forEach((a, i) => {
    if (automationNames.has(a.name)) {
      issues.push(
        issue(
          `automationRules.${i}.name`,
          `duplicate automation rule "${a.name}"`,
        ),
      );
    }
    automationNames.add(a.name);
    // A demo must not depend on network egress, and a sandbox shown to a prospect must not call
    // out on its own: demo pack automation rules may not use the webhook action. Solution packs
    // may use outbound actions only when declared in manifest.outboundActions.
    a.actions.forEach((action, j) => {
      const type =
        typeof action === "object" && action !== null
          ? (action as { type?: unknown }).type // shape is checked by the automation engine at run time
          : undefined;
      if (!isSolution && type === "webhook") {
        issues.push(
          issue(
            `automationRules.${i}.actions.${j}.type`,
            "webhook actions are not allowed in a demo pack",
          ),
        );
      } else if (
        isSolution &&
        typeof type === "string" &&
        isOutboundActionType(type)
      ) {
        const target = extractOutboundTarget(action);
        if (!isOutboundDeclared(type, target, manifest.outboundActions)) {
          issues.push(
            issue(
              `automationRules.${i}.actions.${j}`,
              `outbound action "${type}"${target ? ` (${target})` : ""} is not declared in manifest.outboundActions`,
            ),
          );
        }
      }
    });
  });

  return issues;
}
