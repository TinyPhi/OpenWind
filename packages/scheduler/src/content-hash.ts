/**
 * Content hashes of solution-pack config rows. Here, not in the worker, because per-user erasure
 * (apps/api) must keep a redacted schedule rule's stored hash in step (#1713).
 */
import { createHash } from "node:crypto";

function canonicalize(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(canonicalize);
  if (typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = canonicalize((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

/** Deterministic SHA-256 hash of a config row's content (catches same-second 1-field edits). */
export function stableContentHash(value: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(canonicalize(value)) || "")
    .digest("hex");
}

export function scheduleRuleContentHash(row: {
  description: string | null;
  cronExpr: string;
  timezone: string;
  entityTypeId: string;
  workflowId: string | null;
  template: unknown;
  status: string;
  catchUp: boolean;
}): string {
  return stableContentHash({
    description: row.description,
    cronExpr: row.cronExpr,
    timezone: row.timezone,
    entityTypeId: row.entityTypeId,
    workflowId: row.workflowId,
    template: row.template,
    status: row.status,
    catchUp: row.catchUp,
  });
}
