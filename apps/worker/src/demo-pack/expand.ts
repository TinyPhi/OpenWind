/**
 * Turns the declarative entity plan into a flat, fully-decided list: counts unrolled, `{n}`
 * substituted, generators drawn from the seeded RNG, refs resolved to entity keys. Pure — no
 * database — so the same pack always expands to the same records (spec R2).
 */
import { GeneratorSchema, SEVERITIES, type EntityPlan } from "./schema.js";
import type { Rng } from "./rng.js";
import { offsetMs } from "./offsets.js";

export type Severity = (typeof SEVERITIES)[number];

export interface ExpandedEntity {
  key: string;
  type: string;
  title: string;
  fields: Record<string, unknown>;
  /** field name -> key of an earlier expanded entity. */
  refs: Record<string, string>;
  severity: Severity;
  remark: string;
  /** "auto" or "persona:<id>". */
  assignee: string;
  /** "persona:<id>", or null when the record is created by the system. */
  createdBy: string | null;
  /** Milliseconds relative to apply time; negative = in the past. null = created now. */
  createdOffsetMs: number | null;
  /** Milliseconds after the (possibly shifted) created time. null = engine default. */
  dueOffsetMs: number | null;
  /** State names to move through after the initial state. */
  states: string[];
}

export class PlanExpandError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PlanExpandError";
  }
}

const DEFAULT_REMARK = "Sample record";

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function drawGenerator(
  raw: Record<string, unknown>,
  rng: Rng,
): unknown | undefined {
  const parsed = GeneratorSchema.safeParse(raw);
  if (!parsed.success) return undefined;
  const gen = parsed.data;
  if ("$pick" in gen) return rng.pick(gen.$pick);
  if ("$int" in gen) return rng.int(gen.$int[0], gen.$int[1]);
  throw new PlanExpandError(
    "$between is only valid for created and due, not inside fields",
  );
}

function expandDeep(value: unknown, n: number, rng: Rng): unknown {
  if (typeof value === "string") return value.replaceAll("{n}", String(n));
  if (Array.isArray(value)) return value.map((v) => expandDeep(v, n, rng));
  if (isRecord(value)) {
    const drawn = drawGenerator(value, rng);
    if (drawn !== undefined) return expandDeep(drawn, n, rng);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = expandDeep(v, n, rng);
    return out;
  }
  return value;
}

function expandString(
  value: unknown,
  n: number,
  rng: Rng,
  what: string,
): string {
  const out = expandDeep(value, n, rng);
  if (typeof out !== "string") {
    throw new PlanExpandError(`${what} did not resolve to a string`);
  }
  return out;
}

function expandOffset(
  value: string | Record<string, unknown> | undefined,
  rng: Rng,
): number | null {
  if (value === undefined) return null;
  if (typeof value === "string") return offsetMs(value);
  const parsed = GeneratorSchema.safeParse(value);
  if (parsed.success && "$between" in parsed.data) {
    const a = offsetMs(parsed.data.$between[0]);
    const b = offsetMs(parsed.data.$between[1]);
    return rng.int(Math.min(a, b), Math.max(a, b));
  }
  throw new PlanExpandError("created and due take an offset or $between");
}

export function expandEntities(
  plan: readonly EntityPlan[],
  rng: Rng,
): ExpandedEntity[] {
  const out: ExpandedEntity[] = [];
  const known = new Set<string>();
  const groups = new Map<string, string[]>();

  for (const item of plan) {
    const members: string[] = [];
    for (let n = 1; n <= item.count; n++) {
      const key = item.count === 1 ? item.key : `${item.key}-${n}`;
      if (known.has(key)) {
        throw new PlanExpandError(`duplicate entity key "${key}"`);
      }

      const title = expandString(item.title, n, rng, `title of ${key}`);

      const fields: Record<string, unknown> = {};
      for (const [name, v] of Object.entries(item.fields)) {
        fields[name] = expandDeep(v, n, rng);
      }

      const refs: Record<string, string> = {};
      for (const [field, spec] of Object.entries(item.refs)) {
        const target = expandString(spec, n, rng, `ref ${field} of ${key}`);
        if (target.startsWith("@")) {
          const group = groups.get(target.slice(1));
          if (!group || group.length === 0) {
            throw new PlanExpandError(
              `ref ${field} of ${key}: no earlier group "${target.slice(1)}"`,
            );
          }
          refs[field] = rng.pick(group);
        } else {
          if (!known.has(target)) {
            throw new PlanExpandError(
              `ref ${field} of ${key}: "${target}" is not defined earlier in the plan`,
            );
          }
          refs[field] = target;
        }
      }

      const severityRaw =
        item.severity === undefined
          ? "medium"
          : expandString(item.severity, n, rng, `severity of ${key}`);
      if (!(SEVERITIES as readonly string[]).includes(severityRaw)) {
        throw new PlanExpandError(
          `severity of ${key}: "${severityRaw}" is not valid`,
        );
      }

      const assignee = expandString(
        item.assignee,
        n,
        rng,
        `assignee of ${key}`,
      );
      const createdBy =
        item.createdBy === undefined
          ? null
          : expandString(item.createdBy, n, rng, `createdBy of ${key}`);

      const createdOffsetMs = expandOffset(item.created, rng);
      const dueOffsetMs = expandOffset(item.due, rng);
      if (createdOffsetMs !== null && createdOffsetMs > 0) {
        throw new PlanExpandError(`created of ${key} must be in the past`);
      }
      if (dueOffsetMs !== null && dueOffsetMs <= 0) {
        throw new PlanExpandError(
          `due of ${key} is relative to created and must be after it (use a positive offset)`,
        );
      }

      const choice = rng.weighted(item.paths.map((p) => p.weight));
      // choice indexes item.paths by construction.
      const states = [...(item.paths[choice] as { states: string[] }).states];

      out.push({
        key,
        type: item.type,
        title,
        fields,
        refs,
        // Checked against SEVERITIES just above; the generator path returns unknown.
        severity: severityRaw as Severity,
        remark: item.remark
          ? expandString(item.remark, n, rng, `remark of ${key}`)
          : DEFAULT_REMARK,
        assignee,
        createdBy,
        createdOffsetMs,
        dueOffsetMs,
        states,
      });
      known.add(key);
      members.push(key);
    }
    groups.set(item.key, members);
  }
  return out;
}
