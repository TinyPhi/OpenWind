/**
 * Architectural guard for the integration contract's Option C (PR #1705 review, G-1):
 * `externalRef` and `sourceUrl` reach only tenant admins on internal routes. The
 * stripping is done per route with `applyInternalSourceVisibility`, and routes have
 * missed it more than once (`update-severity`, `set-child-status`, `set-state`, then
 * `create`, `create-child` and `list-children`). This makes the rule self-enforcing:
 * every internal route file that calls an entity-engine function returning a work
 * item either calls the helper or is listed below with the reason it returns none.
 *
 * Third-party routes are out of scope: they format the source block themselves for
 * the owning service (`formatSourceBlock`), which is a different rule.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROUTES_DIR = join(__dirname, "..", "routes");

// Entity-engine functions whose result carries a work item (`EntityInstance`).
const INSTANCE_RETURNING = [
  "createEntity",
  "getEntity",
  "updateEntity",
  "listEntities",
  "setEntityState",
  "createChildRelation",
  "listChildInstances",
  "searchEntities",
];

const CALLS_INSTANCE_FUNCTION = new RegExp(
  `\\b(${INSTANCE_RETURNING.join("|")})\\(`,
);

// Route files that call one of the functions above but never put the work item in
// a response. Paths are relative to apps/api/src/routes.
const RETURNS_NO_INSTANCE: Record<string, string> = {
  "entities/add-tag.ts": "access check only; returns the tag",
  "entities/create-label.ts": "access check only; returns the label",
  "entities/create-reference.ts": "access check only; returns the relations",
  "entities/create-relation.ts": "access check only; returns the relation",
  "entities/delete-reference.ts": "access check only; returns no body",
  "entities/list-events.ts": "access check only; returns events",
  "entities/list-labels.ts": "access check only; returns labels",
  "entities/list-relations.ts": "access check only; returns relations",
  "entities/list-tags.ts": "access check only; returns tags",
  "entities/list-transitions.ts": "access check only; returns transitions",
  "entities/list-workflow-events.ts":
    "access check only; returns workflow events",
  "entities/next-steps.ts":
    "access check only; returns a NextStepsResponseSchema-parsed body",
  "entities/override-state.ts": "access check only; returns the event",
  "entities/remove-tag.ts": "access check only; returns no body",
  "entity-types/export.ts":
    "writes fixed columns and entity fields only, never the source block",
};

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      walk(full, out);
    } else if (entry.endsWith(".ts") && !entry.endsWith(".test.ts")) {
      out.push(full);
    }
  }
  return out;
}

function internalRouteFilesReturningInstances(): string[] {
  return walk(ROUTES_DIR)
    .map((file) => ({
      rel: relative(ROUTES_DIR, file).replace(/\\/g, "/"),
      contents: readFileSync(file, "utf8"),
    }))
    .filter(({ rel }) => !rel.startsWith("third-party/"))
    .filter(({ contents }) => CALLS_INSTANCE_FUNCTION.test(contents))
    .map(({ rel }) => rel);
}

describe("source-field visibility guard (integration contract Option C)", () => {
  it("every internal route returning a work item strips the source fields", () => {
    const missing = internalRouteFilesReturningInstances().filter((rel) => {
      if (rel in RETURNS_NO_INSTANCE) return false;
      const contents = readFileSync(join(ROUTES_DIR, rel), "utf8");
      return !contents.includes("applyInternalSourceVisibility(");
    });
    expect(missing).toEqual([]);
  });

  it("every allowlisted route still exists, calls an instance function and skips the helper", () => {
    const callers = new Set(internalRouteFilesReturningInstances());
    const stale = Object.keys(RETURNS_NO_INSTANCE).filter((rel) => {
      if (!callers.has(rel)) return true;
      const contents = readFileSync(join(ROUTES_DIR, rel), "utf8");
      return contents.includes("applyInternalSourceVisibility(");
    });
    expect(stale).toEqual([]);
  });

  it("finds the routes it is meant to guard", () => {
    const callers = internalRouteFilesReturningInstances();
    for (const rel of [
      "entities/create.ts",
      "entities/create-child.ts",
      "entities/list-children.ts",
      "entities/set-state.ts",
      "entities/get.ts",
    ]) {
      expect(callers).toContain(rel);
    }
  });
});
